import type { UserPackageApiData } from "@/api";
import type { Forward, Node, Tunnel } from "@/pages/forward/types";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useLocation, useNavigate } from "react-router-dom";
import { GitBranch, List, Table2 } from "lucide-react";

import {
  deletePortLink,
  getForwardList,
  getNodeList,
  getTunnelList,
  getUserPackage,
  setForwardTargetLabel,
  userTunnel,
} from "@/api";
import { BatchActionResultModal } from "@/components/batch-action-result-modal";
import { GeoAttribution } from "@/components/country";
import { NetworkGlobe } from "@/components/globe/network-globe";
import {
  buildGlobeModel,
  isGlobeSelectionValid,
  resolveGlobeSelection,
  selectionMatchesForward,
  type GlobeSelection,
} from "@/components/globe/model";
import {
  EmptyHint,
  PageHeader,
  PageShell,
  PageToolbar,
  SelectionBar,
  ViewModeSwitch,
} from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import {
  markPageCached,
  pageCached,
  useCachedState,
} from "@/hooks/use-cached-state";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";
import { useNetworkSnapshot } from "@/hooks/use-network-snapshot";
import { useVisiblePolling } from "@/hooks/use-visible-polling";
import { useI18n } from "@/i18n";
import {
  AddressListModal,
  BatchChangeTunnelModal,
  BatchDeleteModal,
  DeleteForwardModal,
  ResetFlowModal,
} from "@/pages/forward/confirm-modals";
import { DiagnosisModal } from "@/pages/forward/diagnosis-modal";
import { ForwardFilterModal } from "@/pages/forward/filter-modal";
import { ForwardActionSheet } from "@/pages/forward/forward-action-sheet";
import { ForwardFormModal } from "@/pages/forward/forward-form-modal";
import {
  ForwardCompactListView,
  ForwardGroupedListView,
  ForwardQuotaBanner,
  ForwardTableView,
  getAddressCount,
} from "@/pages/forward/forward-views";
import {
  splitForwardTargets,
  targetIdentityKey,
} from "@/pages/forward/address";
import { mapForwardApiItems } from "@/pages/forward/grouping";
import { withNetworkLatency } from "@/pages/forward/network-latency-context";
import { NetworkPathView } from "@/pages/forward/network-path-view";
import {
  buildPortLinkMarkers,
  type PortLinkMarkerInfo,
} from "@/pages/forward/port-link";
import {
  PortLinkModal,
  UnmarkPortLinkModal,
} from "@/pages/forward/port-link-modals";
import { ExportModal, ImportModal } from "@/pages/forward/import-export";
import { buildForwardOrder, FORWARD_ORDER_KEY } from "@/pages/forward/order";
import { useForwardBatchActions } from "@/pages/forward/use-forward-batch-actions";
import { useForwardCrud } from "@/pages/forward/use-forward-crud";
import { useForwardGrouping } from "@/pages/forward/use-forward-grouping";
import { useForwardImportExport } from "@/pages/forward/use-forward-import-export";
import { Alert } from "@/shadcn-bridge/heroui/alert";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Progress } from "@/shadcn-bridge/heroui/progress";
import { saveOrder } from "@/utils/order-storage";
import { getRoleId, getUserId } from "@/utils/session";
import { MAX_RENDERED_SEGMENTS } from "@/lib/render-limit";

// A revisit shows the last data at once and reloads in the background.
const PAGE = "forward";

export default function ForwardPage() {
  const { t: tr } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const tokenUserId = getUserId();
  const tokenRoleId = getRoleId();
  const isAdmin = tokenRoleId === 0;
  const [userQuota, setUserQuota] = useState<
    UserPackageApiData["userInfo"] | null
  >(null);

  useEffect(() => {
    if (isAdmin) return;
    getUserPackage()
      .then((res) => {
        if (res.code === 0 && res.data?.userInfo) {
          setUserQuota(res.data.userInfo);
        }
      })
      .catch(() => {});
  }, [isAdmin]);

  const [viewMode, setViewMode] = useLocalStorageState<
    "path" | "list" | "table"
  >("forward-view-mode", "path");
  const {
    snapshot: networkSnapshot,
    loading: networkSnapshotLoading,
    error: networkSnapshotError,
    reload: reloadNetworkSnapshot,
    refreshSegment,
  } = useNetworkSnapshot();
  const [globeSelection, setGlobeSelection] = useState<GlobeSelection | null>(
    null,
  );
  const globeModel = useMemo(
    () =>
      buildGlobeModel({
        servers: (networkSnapshot?.nodes ?? []).map((node) => ({
          id: node.id,
          name: node.name,
          status: node.status,
          countryCode: node.countryCode,
          countrySource: node.countrySource,
        })),
        externalNodes: networkSnapshot?.externalNodes ?? [],
        segments: networkSnapshot?.segments ?? [],
        results: networkSnapshot?.results ?? {},
      }),
    [networkSnapshot],
  );
  const activeGlobeSelection = useMemo(
    () => resolveGlobeSelection(globeModel, globeSelection),
    [globeModel, globeSelection],
  );
  const globeForwardIds = useMemo(
    () =>
      activeGlobeSelection
        ? selectionMatchesForward(globeModel, activeGlobeSelection)
        : null,
    [activeGlobeSelection, globeModel],
  );

  useEffect(() => {
    setGlobeSelection(null);
  }, [tokenUserId, tokenRoleId]);

  useEffect(() => {
    if (!globeSelection || !networkSnapshot) return;
    if (!isGlobeSelectionValid(globeModel, globeSelection)) {
      setGlobeSelection(null);
    }
  }, [globeModel, globeSelection, networkSnapshot]);
  const [loading, setLoading] = useState(true);
  const [forwards, setForwards] = useCachedState<Forward[]>(
    PAGE,
    "forwards",
    [],
  );
  const [tunnels, setTunnels] = useCachedState<Tunnel[]>(PAGE, "tunnels", []);
  const [allTunnels, setAllTunnels] = useCachedState<Tunnel[]>(
    PAGE,
    "allTunnels",
    [],
  );
  const [nodes, setNodes] = useCachedState<Node[]>(PAGE, "nodes", []);
  const [forwardOrder, setForwardOrder] = useCachedState<number[]>(
    PAGE,
    "forwardOrder",
    [],
  );
  const [sheetForwardId, setSheetForwardId] = useState<number | null>(null);
  const requestedForwardId = (location.state as { forwardId?: number } | null)
    ?.forwardId;

  useEffect(() => {
    if (!requestedForwardId || loading) return;
    const target = forwards.find((item) => item.id === requestedForwardId);

    if (target) setSheetForwardId(target.id);
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: null,
    });
  }, [
    forwards,
    loading,
    location.pathname,
    location.search,
    navigate,
    requestedForwardId,
  ]);
  const [markForward, setMarkForward] = useState<Forward | null>(null);
  const [pendingUnmarkMarker, setPendingUnmarkMarker] =
    useState<PortLinkMarkerInfo | null>(null);

  const applyForwardList = useCallback(
    (items: Forward[]) => {
      setForwards(items);

      const currentUserId = getUserId();
      const { order, fromDatabase } = buildForwardOrder(items, currentUserId);

      setForwardOrder(order);

      if (fromDatabase) {
        saveOrder(FORWARD_ORDER_KEY, order);
      }
    },
    [setForwardOrder, setForwards],
  );

  const forwardListRequestSeq = useRef(0);
  const forwardLoadRequestSeq = useRef(0);
  const invalidateForwardListRequests = useCallback(() => {
    forwardListRequestSeq.current += 1;
  }, []);
  const refreshForwardList = useCallback(
    async (lod = true, syncNetwork = true) => {
      const requestId = ++forwardListRequestSeq.current;

      if (lod) {
        setLoading(true);
      }

      try {
        const forwardsRes = await getForwardList();

        if (requestId === forwardListRequestSeq.current) {
          if (forwardsRes.code === 0) {
            applyForwardList(mapForwardApiItems(forwardsRes.data || []));
          } else {
            toast.error(forwardsRes.msg || "获取规则列表失败");
          }
        }
        if (
          requestId === forwardListRequestSeq.current &&
          forwardsRes.code === 0 &&
          syncNetwork
        ) {
          void reloadNetworkSnapshot();
        }
      } catch {
        if (requestId === forwardListRequestSeq.current) {
          toast.error("获取规则列表失败");
        }
      } finally {
        if (lod && requestId === forwardListRequestSeq.current) {
          setLoading(false);
        }
      }
    },
    [applyForwardList, reloadNetworkSnapshot],
  );

  const loadData = useCallback(
    async (lod = true) => {
      const requestId = ++forwardLoadRequestSeq.current;

      setLoading(lod);
      try {
        // One round trip: the lists don't depend on each other.
        const [tunnelsRes, [allTunnelsRes, nodesRes]] = await Promise.all([
          userTunnel(),
          Promise.allSettled([getTunnelList(), getNodeList()]),
          refreshForwardList(false, false),
        ]);

        if (requestId !== forwardLoadRequestSeq.current) return;
        if (tunnelsRes.code === 0) {
          setTunnels(tunnelsRes.data || []);
        }

        if (
          allTunnelsRes.status === "fulfilled" &&
          allTunnelsRes.value.code === 0
        ) {
          setAllTunnels((allTunnelsRes.value.data || []) as Tunnel[]);
        }

        if (nodesRes.status === "fulfilled" && nodesRes.value.code === 0) {
          setNodes((nodesRes.value.data || []) as Node[]);
        }

        markPageCached(PAGE);
      } catch {
        if (requestId === forwardLoadRequestSeq.current) {
          toast.error("加载数据失败");
        }
      } finally {
        if (requestId === forwardLoadRequestSeq.current) {
          setLoading(false);
        }
      }
    },
    [refreshForwardList, setAllTunnels, setNodes, setTunnels],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useVisiblePolling(
    useCallback(() => refreshForwardList(false, false), [refreshForwardList]),
    15_000,
  );

  const {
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
  } = useForwardGrouping({
    pageKey: PAGE,
    isAdmin,
    tokenUserId,
    forwards,
    forwardOrder,
    allowedForwardIds: globeForwardIds,
    refreshForwardList,
  });

  const {
    selectMode,
    setSelectMode,
    selectedIds,
    batchDeleteModalOpen,
    setBatchDeleteModalOpen,
    batchChangeTunnelModalOpen,
    setBatchChangeTunnelModalOpen,
    batchTargetTunnelId,
    setBatchTargetTunnelId,
    batchLoading,
    batchProgress,
    batchResultModal,
    handleBatchResultModalOpenChange,
    toggleSelect,
    removeSelectedId,
    selectAllIds,
    deselectAll,
    exitSelectMode,
    handleBatchDelete,
    handleBatchToggleService,
    handleBatchRedeploy,
    handleBatchChangeTunnel,
  } = useForwardBatchActions({ refreshForwardList });

  const {
    modalOpen,
    setModalOpen,
    deleteModalOpen,
    setDeleteModalOpen,
    resetFlowModalOpen,
    addressModalOpen,
    setAddressModalOpen,
    diagnosisModalOpen,
    setDiagnosisModalOpen,
    isEdit,
    submitLoading,
    deleteLoading,
    resetFlowLoading,
    diagnosisLoading,
    setDiagnosisLoading,
    forwardToDelete,
    forwardToResetFlow,
    currentDiagnosisForward,
    diagnosisError,
    diagnosisResult,
    diagnosisProgress,
    diagnosisAbortRef,
    addressModalTitle,
    addressList,
    form,
    setForm,
    setInIpTouched,
    errors,
    currentTunnelIpOptions,
    isCurrentTunnelMultiEntrance,
    portRangeText,
    handleAdd,
    handleEdit,
    handleDelete,
    handleResetFlow,
    handleResetFlowModalOpenChange,
    confirmResetFlow,
    confirmDelete,
    handleTunnelChange,
    handleSubmit,
    handleServiceToggle,
    handleDiagnose,
    showAddressModal,
    copyToClipboard,
    copyAddress,
    copyAllAddresses,
  } = useForwardCrud({
    forwards,
    setForwards,
    setForwardOrder,
    tunnels,
    allTunnels,
    nodes,
    refreshForwardList,
    invalidateForwardListRequests,
    removeSelectedId,
  });

  const {
    exportModalOpen,
    setExportModalOpen,
    exportData,
    setExportData,
    exportLoading,
    selectedTunnelForExport,
    setSelectedTunnelForExport,
    handleExport,
    executeExport,
    copyExportData,
    importModalOpen,
    setImportModalOpen,
    importData,
    setImportData,
    importLoading,
    importFormat,
    setImportFormat,
    selectedTunnelForImport,
    setSelectedTunnelForImport,
    importResults,
    setImportResults,
    handleImport,
    executeImport,
  } = useForwardImportExport({
    sortedForwards,
    refreshForwardList,
  });

  const pathFilterIds = useMemo(() => {
    if (sortedForwards.length === forwards.length) {
      return undefined;
    }

    return new Set(sortedForwards.map((forward) => forward.id));
  }, [forwards.length, sortedForwards]);

  const limitedSortedForwards = useMemo(
    () => sortedForwards.slice(0, MAX_RENDERED_SEGMENTS),
    [sortedForwards],
  );
  const limitedForwardIds = useMemo(
    () => new Set(limitedSortedForwards.map((forward) => forward.id)),
    [limitedSortedForwards],
  );
  const limitedSortableForwardIds = useMemo(
    () => sortableForwardIds.filter((id) => limitedForwardIds.has(id)),
    [limitedForwardIds, sortableForwardIds],
  );
  const limitedGroupedForwards = useMemo(() => {
    let remaining = MAX_RENDERED_SEGMENTS;
    const groups = [];

    for (const group of groupedForwards) {
      if (remaining <= 0) break;
      const tunnels = [];

      for (const tunnel of group.tunnels) {
        if (remaining <= 0) break;
        const items = tunnel.items.slice(0, remaining);

        remaining -= items.length;
        if (items.length > 0) {
          tunnels.push({ ...tunnel, items });
        }
      }
      if (tunnels.length > 0) {
        groups.push({ ...group, tunnels });
      }
    }

    return groups;
  }, [groupedForwards]);
  const hiddenForwardCount = Math.max(
    0,
    sortedForwards.length - limitedSortedForwards.length,
  );

  const groupedOrCompactList = compactMode ? (
    <ForwardCompactListView
      forwards={limitedSortedForwards}
      selectMode={selectMode}
      selectedIds={selectedIds}
      sensors={sensors}
      sortableForwardIds={limitedSortableForwardIds}
      onDragEnd={handleDragEnd}
      onOpenSheet={setSheetForwardId}
      onToggleSelect={toggleSelect}
      onToggleService={handleServiceToggle}
    />
  ) : (
    <ForwardGroupedListView
      collapsedTunnelGroups={sanitizedCollapsedTunnelGroups}
      groupedForwards={limitedGroupedForwards}
      isAdmin={isAdmin}
      selectMode={selectMode}
      selectedIds={selectedIds}
      sensors={sensors}
      tokenUserId={tokenUserId}
      onDragEnd={handleDragEnd}
      onOpenSheet={setSheetForwardId}
      onToggleGroupCollapsed={toggleTunnelGroupCollapsed}
      onToggleSelect={toggleSelect}
      onToggleService={handleServiceToggle}
    />
  );

  const selectAll = () => {
    selectAllIds(sortedForwards.map((f) => f.id));
  };

  const isAllSelected = useMemo(
    () =>
      sortedForwards.length > 0 && selectedIds.size === sortedForwards.length,
    [sortedForwards, selectedIds],
  );

  const sheetForward = useMemo(
    () => forwards.find((f) => f.id === sheetForwardId) ?? null,
    [forwards, sheetForwardId],
  );
  const sheetPortLinks = useMemo(
    () => buildPortLinkMarkers(networkSnapshot, sheetForwardId),
    [networkSnapshot, sheetForwardId],
  );
  const sheetTargetIxStates = useMemo(() => {
    if (!sheetForward) return [];
    const markedByIdentity = new Map<string, boolean>();

    for (const seg of networkSnapshot?.segments ?? []) {
      if (seg.forwardId !== sheetForward.id) continue;
      const key = targetIdentityKey(seg.target.raw);

      if (!key) continue;
      const marked = seg.target.ixEntry === true;

      if (!markedByIdentity.has(key) || marked) {
        markedByIdentity.set(key, marked);
      }
    }

    return splitForwardTargets(sheetForward.remoteAddr).map((target) => ({
      target,
      ixEntry: markedByIdentity.get(targetIdentityKey(target)) === true,
    }));
  }, [networkSnapshot, sheetForward]);
  const handleToggleTargetIxEntry = async (
    forward: Forward,
    target: string,
    ixEntry: boolean,
  ) => {
    try {
      const res = await setForwardTargetLabel({
        forwardId: forward.id,
        target,
        ixEntry,
      });

      if (res.code !== 0) {
        toast.error(res.msg || "设置 IX 入口标签失败");

        return;
      }
      toast.success(ixEntry ? "已标记 IX 入口" : "已取消 IX 入口");
      await reloadNetworkSnapshot();
    } catch {
      toast.error("设置 IX 入口标签失败");
    }
  };
  const handleMarkPortLink = (forward: Forward) => {
    setSheetForwardId(null);
    setMarkForward(forward);
  };
  const handleRequestUnmarkPortLink = (marker: PortLinkMarkerInfo) => {
    setSheetForwardId(null);
    setPendingUnmarkMarker(marker);
  };
  const handleConfirmUnmarkPortLink = async (marker: PortLinkMarkerInfo) => {
    const res = await deletePortLink({ id: marker.id });

    if (res.code !== 0) {
      toast.error(res.msg || "解除标记失败");

      return;
    }
    toast.success("已解除端口互联标记");
    setPendingUnmarkMarker(null);
    await reloadNetworkSnapshot();
  };

  const addAction = { key: "add", label: tr("新建规则"), onPress: handleAdd };
  const filterCount = activeFilterCount - (searchParams.name.trim() ? 1 : 0);

  if ((loading && !pageCached(PAGE)) || !groupPreferenceHydrated) {
    return <PageLoadingState message="正在加载..." />;
  }

  return withNetworkLatency(
    { snapshot: networkSnapshot, refreshSegment },
    <PageShell>
      <PageHeader primary={addAction} title={tr("转发规则")} />

      {!isAdmin && userQuota && (
        <ForwardQuotaBanner
          forwardCount={forwards.length}
          userQuota={userQuota}
        />
      )}

      {selectMode ? (
        <SelectionBar
          actions={[
            {
              key: "enable",
              label: tr("启用"),
              disabled: batchLoading,
              onPress: () => handleBatchToggleService(true),
            },
            {
              key: "disable",
              label: tr("停用"),
              disabled: batchLoading,
              onPress: () => handleBatchToggleService(false),
            },
            {
              key: "redeploy",
              label: tr("重新下发"),
              disabled: batchLoading,
              onPress: handleBatchRedeploy,
            },
            {
              key: "tunnel",
              label: tr("换隧道"),
              disabled: batchLoading,
              onPress: () => setBatchChangeTunnelModalOpen(true),
            },
            {
              key: "delete",
              label: tr("删除"),
              danger: true,
              disabled: batchLoading,
              onPress: () => setBatchDeleteModalOpen(true),
            },
          ]}
          allSelected={isAllSelected}
          count={selectedIds.size}
          onExit={exitSelectMode}
          onToggleAll={() => (isAllSelected ? deselectAll() : selectAll())}
        />
      ) : (
        <PageToolbar
          more={[
            { key: "import", label: tr("导入"), onPress: handleImport },
            {
              key: "export",
              label: tr("导出"),
              disabled: exportLoading,
              onPress: handleExport,
            },
            {
              key: "batch",
              label: tr("批量操作"),
              disabled: sortedForwards.length === 0,
              onPress: () => setSelectMode(true),
            },
          ]}
          placeholder={tr("搜索规则名称")}
          search={searchParams.name}
          onSearch={(name) => setSearchParams((prev) => ({ ...prev, name }))}
        >
          <Button
            className="h-9 shrink-0 rounded-lg text-[0.8125rem]"
            color={filterCount > 0 ? "primary" : "default"}
            size="sm"
            variant="flat"
            onPress={() => setIsSearchModalOpen(true)}
          >
            {filterCount > 0
              ? tr("筛选 · {count}", { count: filterCount })
              : tr("筛选")}
          </Button>
          <ViewModeSwitch
            ariaLabel={tr("视图模式")}
            options={[
              {
                key: "path",
                label: tr("完整路径"),
                icon: <GitBranch className="h-3.5 w-3.5" />,
              },
              {
                key: "list",
                label: tr("分组"),
                icon: <List className="h-3.5 w-3.5" />,
              },
              {
                key: "table",
                label: tr("表格"),
                icon: <Table2 className="h-3.5 w-3.5" />,
              },
            ]}
            value={viewMode}
            onChange={setViewMode}
          />
        </PageToolbar>
      )}

      {batchProgress.active && (
        <div className="mb-3">
          <Alert
            color="primary"
            description={batchProgress.label}
            variant="flat"
          />
          <Progress
            aria-label={batchProgress.label}
            className="mt-3"
            color="primary"
            size="sm"
            value={batchProgress.percent}
          />
        </div>
      )}

      <NetworkGlobe
        className="mb-3"
        model={globeModel}
        pageKey="forward"
        scope={networkSnapshot?.scope}
        selection={activeGlobeSelection}
        onSelectionChange={setGlobeSelection}
      />

      {forwards.length === 0 ? (
        <EmptyHint
          action={addAction}
          text={tr("还没有转发规则。新建一条，把入口端口的流量转发到目标地址")}
        />
      ) : sortedForwards.length === 0 ? (
        <EmptyHint
          action={
            activeGlobeSelection
              ? {
                  key: "clear-globe",
                  label: tr("清除地图条件"),
                  onPress: () => setGlobeSelection(null),
                }
              : {
                  key: "reset",
                  label: tr("清空条件"),
                  onPress: resetSearchParams,
                }
          }
          text={tr("没有匹配的规则")}
        />
      ) : viewMode === "path" ? (
        <div className="space-y-3">
          {networkSnapshotError && (
            <Alert
              color="warning"
              description={tr("路径快照加载失败，已保留原规则管理列表")}
              variant="flat"
            />
          )}
          {networkSnapshot ? (
            <NetworkPathView
              filterForwardIds={pathFilterIds}
              snapshot={networkSnapshot}
              onOpenSheet={setSheetForwardId}
              onUnmarkPortLink={handleRequestUnmarkPortLink}
            />
          ) : (
            <>
              {networkSnapshotLoading && (
                <div className="text-xs text-muted-data">
                  {tr("正在加载完整路径...")}
                </div>
              )}
              {groupedOrCompactList}
            </>
          )}
        </div>
      ) : viewMode === "table" ? (
        <>
          {hiddenForwardCount > 0 && (
            <div
              className="mb-3 rounded-xl border border-warning/40 bg-warning/5 px-4 py-2.5 text-xs text-warning"
              data-testid="forward-render-limit-notice"
            >
              {tr(
                "共 {total} 条规则，当前仅渲染前 {count} 条。请使用搜索或筛选缩小范围。",
                {
                  total: sortedForwards.length,
                  count: MAX_RENDERED_SEGMENTS,
                },
              )}
            </div>
          )}
          <ForwardTableView
            forwards={limitedSortedForwards}
            selectMode={selectMode}
            selectedIds={selectedIds}
            onOpenSheet={setSheetForwardId}
            onToggleSelect={toggleSelect}
            onToggleService={handleServiceToggle}
          />
        </>
      ) : (
        <>
          {hiddenForwardCount > 0 && (
            <div
              className="mb-3 rounded-xl border border-warning/40 bg-warning/5 px-4 py-2.5 text-xs text-warning"
              data-testid="forward-render-limit-notice"
            >
              {tr(
                "共 {total} 条规则，当前仅渲染前 {count} 条。请使用搜索或筛选缩小范围。",
                {
                  total: sortedForwards.length,
                  count: MAX_RENDERED_SEGMENTS,
                },
              )}
            </div>
          )}
          {groupedOrCompactList}
        </>
      )}

      <ForwardActionSheet
        forward={sheetForward}
        portLinks={sheetPortLinks}
        targetIxStates={sheetTargetIxStates}
        onClose={() => setSheetForwardId(null)}
        onCopyToClipboard={copyToClipboard}
        onDelete={handleDelete}
        onDiagnose={handleDiagnose}
        onEdit={handleEdit}
        onMarkPortLink={handleMarkPortLink}
        onResetFlow={handleResetFlow}
        onShowAddressModal={showAddressModal}
        onToggleIxEntry={handleToggleTargetIxEntry}
        onToggleService={handleServiceToggle}
        onUnmarkPortLink={handleRequestUnmarkPortLink}
      />

      <PortLinkModal
        forward={markForward}
        onClose={() => setMarkForward(null)}
        onMarked={() => reloadNetworkSnapshot()}
      />

      <UnmarkPortLinkModal
        marker={pendingUnmarkMarker}
        onClose={() => setPendingUnmarkMarker(null)}
        onConfirm={handleConfirmUnmarkPortLink}
      />

      {/* 新增/编辑模态框 */}
      <ForwardFormModal
        currentTunnelIpOptions={currentTunnelIpOptions}
        errors={errors}
        form={form}
        getAddressCount={getAddressCount}
        handleSubmit={handleSubmit}
        handleTunnelChange={handleTunnelChange}
        isCurrentTunnelMultiEntrance={isCurrentTunnelMultiEntrance}
        isEdit={isEdit}
        modalOpen={modalOpen}
        portRangeText={portRangeText}
        setForm={setForm}
        setInIpTouched={setInIpTouched}
        setModalOpen={setModalOpen}
        submitLoading={submitLoading}
        tunnels={tunnels}
      />

      {/* 删除确认模态框 */}
      <DeleteForwardModal
        confirmDelete={confirmDelete}
        deleteLoading={deleteLoading}
        deleteModalOpen={deleteModalOpen}
        forwardToDelete={forwardToDelete}
        setDeleteModalOpen={setDeleteModalOpen}
      />

      {/* 规则流量清零确认模态框 */}
      <ResetFlowModal
        confirmResetFlow={confirmResetFlow}
        forwardToResetFlow={forwardToResetFlow}
        handleResetFlowModalOpenChange={handleResetFlowModalOpenChange}
        resetFlowLoading={resetFlowLoading}
        resetFlowModalOpen={resetFlowModalOpen}
      />

      {/* 地址列表弹窗 */}
      <AddressListModal
        addressList={addressList}
        addressModalOpen={addressModalOpen}
        addressModalTitle={addressModalTitle}
        copyAddress={copyAddress}
        copyAllAddresses={copyAllAddresses}
        setAddressModalOpen={setAddressModalOpen}
      />

      {/* 导出数据模态框 */}
      <ExportModal
        copyExportData={copyExportData}
        executeExport={executeExport}
        exportData={exportData}
        exportLoading={exportLoading}
        exportModalOpen={exportModalOpen}
        selectedTunnelForExport={selectedTunnelForExport}
        setExportData={setExportData}
        setExportModalOpen={setExportModalOpen}
        setSelectedTunnelForExport={setSelectedTunnelForExport}
        tunnels={tunnels}
      />

      {/* 导入数据模态框 */}
      <ImportModal
        executeImport={executeImport}
        importData={importData}
        importFormat={importFormat}
        importLoading={importLoading}
        importModalOpen={importModalOpen}
        importResults={importResults}
        selectedTunnelForImport={selectedTunnelForImport}
        setImportData={setImportData}
        setImportFormat={setImportFormat}
        setImportModalOpen={setImportModalOpen}
        setImportResults={setImportResults}
        setSelectedTunnelForImport={setSelectedTunnelForImport}
        tunnels={tunnels}
      />

      {/* 诊断结果模态框 */}
      <DiagnosisModal
        currentDiagnosisForward={currentDiagnosisForward}
        diagnosisAbortRef={diagnosisAbortRef}
        diagnosisError={diagnosisError}
        diagnosisLoading={diagnosisLoading}
        diagnosisModalOpen={diagnosisModalOpen}
        diagnosisProgress={diagnosisProgress}
        diagnosisResult={diagnosisResult}
        handleDiagnose={handleDiagnose}
        setDiagnosisLoading={setDiagnosisLoading}
        setDiagnosisModalOpen={setDiagnosisModalOpen}
      />

      {/* 批量删除确认模态框 */}
      <BatchDeleteModal
        batchDeleteModalOpen={batchDeleteModalOpen}
        batchLoading={batchLoading}
        handleBatchDelete={handleBatchDelete}
        selectedIds={selectedIds}
        setBatchDeleteModalOpen={setBatchDeleteModalOpen}
      />

      {/* 批量换隧道模态框 */}
      <BatchChangeTunnelModal
        batchChangeTunnelModalOpen={batchChangeTunnelModalOpen}
        batchLoading={batchLoading}
        batchTargetTunnelId={batchTargetTunnelId}
        handleBatchChangeTunnel={handleBatchChangeTunnel}
        selectedIds={selectedIds}
        setBatchChangeTunnelModalOpen={setBatchChangeTunnelModalOpen}
        setBatchTargetTunnelId={setBatchTargetTunnelId}
        tunnels={tunnels}
      />

      {/* 搜索与筛选五合一模态框 */}
      <ForwardFilterModal
        isSearchModalOpen={isSearchModalOpen}
        resetSearchParams={resetSearchParams}
        searchParams={searchParams}
        setIsSearchModalOpen={setIsSearchModalOpen}
        setSearchParams={setSearchParams}
        tunnels={tunnels}
      />

      <BatchActionResultModal
        failures={batchResultModal.failures}
        isOpen={batchResultModal.open}
        summary={batchResultModal.summary}
        title={batchResultModal.title}
        onOpenChange={handleBatchResultModalOpenChange}
      />
      <GeoAttribution />
    </PageShell>,
  );
}
