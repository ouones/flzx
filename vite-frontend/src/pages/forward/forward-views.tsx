import type {
  DragEndEvent,
  SensorDescriptor,
  SensorOptions,
} from "@dnd-kit/core";
import type {
  Forward,
  ForwardGroupCollapsedMap,
  ForwardTunnelGroup,
} from "@/pages/forward/types";

import { DndContext, pointerWithin } from "@dnd-kit/core";
import {
  rectSortingStrategy,
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useMemo } from "react";

import { ListGroup, ListRow } from "@/components/page-kit";
import { useI18n } from "@/i18n";
import { hasMultipleAddresses } from "@/pages/forward/address";
import {
  buildTunnelGroupCollapseKey,
  buildTunnelGroupSortableId,
  UNCATEGORIZED_FORWARD_TUNNEL_NAME,
} from "@/pages/forward/grouping";
import {
  ForwardLatencySummary,
  ForwardLatencyTableCells,
} from "@/pages/forward/segment-latency-view";
import { buildForwardLatencyRows } from "@/pages/forward/segment-latency";
import { useNetworkLatency } from "@/pages/forward/network-latency-context";
import {
  getForwardDisplayFlow,
  getForwardRowStatus,
  SortableForwardRow,
  SortableTunnelGroup,
} from "@/pages/forward/sortable";
import { Checkbox } from "@/shadcn-bridge/heroui/checkbox";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Switch } from "@/shadcn-bridge/heroui/switch";
import { formatTrafficFlow } from "@/utils/traffic-scope";

export const getStatusDisplay = (status: number) => {
  switch (status) {
    case 1:
      return { color: "success", text: "正常" };
    case 0:
      return { color: "warning", text: "暂停" };
    case -1:
      return { color: "danger", text: "异常" };
    default:
      return { color: "default", text: "未知" };
  }
};

export const getStrategyDisplay = (strategy: string) => {
  switch (strategy) {
    case "hash":
      return { color: "primary", text: "IP 哈希" };
    case "round":
    default:
      return { color: "success", text: "轮询" };
  }
};

export const getAddressCount = (addressString: string): number => {
  if (!addressString) return 0;
  const addresses = addressString
    .split("\n")
    .map((addr) => addr.trim())
    .filter((addr) => addr);

  return addresses.length;
};

export const hasForwardFlow = (forward: Forward) =>
  getForwardDisplayFlow(forward) > 0 || forward.inFlow + forward.outFlow > 0;

export const getForwardFlowText = (inFlow = 0, outFlow = 0): string =>
  formatTrafficFlow(inFlow, outFlow);

interface ForwardRowRenderProps {
  forward: Forward;
  showTunnel: boolean;
  selectMode: boolean;
  selected: boolean;
  onOpenSheet: (forwardId: number) => void;
  onToggleSelect: (forwardId: number) => void;
  onToggleService: (forward: Forward) => Promise<void>;
}

function ForwardSortableListRow({
  forward,
  showTunnel,
  selectMode,
  selected,
  onOpenSheet,
  onToggleSelect,
  onToggleService,
}: ForwardRowRenderProps) {
  const statusDisplay = getStatusDisplay(forward.status);
  const canToggle = forward.status === 1 || forward.status === 0;
  const traffic = getForwardFlowText(forward.inFlow, forward.outFlow);

  return (
    <SortableForwardRow id={forward.id}>
      {(handle) => (
        <ListRow
          badges={
            <>
              {forward.status !== 1 && (
                <Chip
                  className="shrink-0"
                  color={forward.status === -1 ? "danger" : "default"}
                  size="sm"
                  variant="flat"
                >
                  {statusDisplay.text}
                </Chip>
              )}
              {hasMultipleAddresses(forward.remoteAddr) && (
                <Chip className="shrink-0" size="sm" variant="flat">
                  {getStrategyDisplay(forward.strategy).text}
                </Chip>
              )}
            </>
          }
          footer={<ForwardLatencySummary forward={forward} />}
          inlineFooter="center"
          meta={showTunnel && forward.tunnelName}
          right={
            <div className="flex flex-col-reverse items-center gap-1.5 sm:flex-row sm:gap-5">
              <button
                aria-label={`查看${forward.name}详情，流量 ${traffic}`}
                className="whitespace-nowrap text-right text-xs tabular-nums text-default-700 hover:underline sm:min-w-24 sm:text-sm"
                tabIndex={-1}
                type="button"
                onClick={() => onOpenSheet(forward.id)}
              >
                {traffic}
              </button>
              <span className="flex min-w-[4.25rem] items-center justify-end gap-2">
                {canToggle && (
                  <Switch
                    aria-label={`启用${forward.name}`}
                    className="relative before:absolute before:-inset-y-1.5 before:inset-x-0 sm:before:hidden"
                    isSelected={Boolean(forward.serviceRunning)}
                    size="sm"
                    onValueChange={() => void onToggleService(forward)}
                  />
                )}
                {handle}
              </span>
            </div>
          }
          selectMode={selectMode}
          selected={selected}
          selectionRight={
            <span className="whitespace-nowrap text-xs tabular-nums sm:text-sm">
              {traffic}
            </span>
          }
          status={getForwardRowStatus(forward.status)}
          statusTitle={statusDisplay.text}
          title={
            <span className="text-[0.9375rem] font-medium">{forward.name}</span>
          }
          onPress={() => onOpenSheet(forward.id)}
          onSelect={() => onToggleSelect(forward.id)}
        />
      )}
    </SortableForwardRow>
  );
}

export function ForwardTableView({
  forwards,
  selectMode,
  selectedIds,
  onOpenSheet,
  onToggleSelect,
  onToggleService,
}: {
  forwards: Forward[];
  selectMode: boolean;
  selectedIds: Set<number>;
  onOpenSheet: (forwardId: number) => void;
  onToggleSelect: (forwardId: number) => void;
  onToggleService: (forward: Forward) => Promise<void>;
}) {
  const { t: tr } = useI18n();

  return (
    <div className="phone-card phone-card-fill overflow-x-auto rounded-xl bg-content1 shadow-panel">
      <table className="w-full min-w-[920px] text-left text-[0.8125rem]">
        <thead className="border-b border-divider bg-default-50/70 text-muted-data">
          <tr>
            {selectMode && <th className="w-9 px-3 py-2.5" />}
            <th className="px-3 py-2.5 font-medium">{tr("规则名称")}</th>
            <th className="px-3 py-2.5 font-medium">{tr("所属隧道")}</th>
            <th className="px-3 py-2.5 font-medium">{tr("入口 → 目标")}</th>
            <th className="px-3 py-2.5 font-medium">{tr("分段延迟")}</th>
            <th className="px-3 py-2.5 text-right font-medium">{tr("流量")}</th>
            {!selectMode && (
              <th className="px-3 py-2.5 text-right font-medium">
                {tr("状态")}
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-divider">
          {forwards.map((forward) => {
            return (
              <ForwardTableRows
                key={forward.id}
                forward={forward}
                selectMode={selectMode}
                selected={selectMode && selectedIds.has(forward.id)}
                onOpenSheet={onOpenSheet}
                onToggleSelect={onToggleSelect}
                onToggleService={onToggleService}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ForwardTableRows({
  forward,
  selectMode,
  selected,
  onOpenSheet,
  onToggleSelect,
  onToggleService,
}: {
  forward: Forward;
  selectMode: boolean;
  selected: boolean;
  onOpenSheet: (forwardId: number) => void;
  onToggleSelect: (forwardId: number) => void;
  onToggleService: (forward: Forward) => Promise<void>;
}) {
  const latency = useNetworkLatency();
  const groups = useMemo(
    () => buildForwardLatencyRows(forward, latency?.snapshot ?? null),
    [forward, latency?.snapshot],
  );
  const rows = groups.length > 0 ? groups : [undefined];
  const statusDisplay = getStatusDisplay(forward.status);
  const canToggle = forward.status === 1 || forward.status === 0;
  const rowStatus = getForwardRowStatus(forward.status);

  return rows.map((group, index) => {
    const first = index === 0;
    const rowSpan = rows.length;

    return (
      <tr
        key={group?.key ?? `${forward.id}:configured`}
        className={`cursor-pointer transition-colors ${
          selected ? "bg-default-100" : "hover:bg-default-50"
        }`}
        onClick={() =>
          selectMode ? onToggleSelect(forward.id) : onOpenSheet(forward.id)
        }
      >
        {first && selectMode && (
          <td
            className="px-3 py-2.5"
            rowSpan={rowSpan}
            onClick={(event) => event.stopPropagation()}
          >
            <Checkbox
              isSelected={selected}
              onValueChange={() => onToggleSelect(forward.id)}
            />
          </td>
        )}
        {first && (
          <td className="max-w-[14rem] px-3 py-2.5" rowSpan={rowSpan}>
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  rowStatus === "ok"
                    ? "bg-success"
                    : rowStatus === "bad"
                      ? "bg-danger"
                      : rowStatus === "warn"
                        ? "bg-warning"
                        : "bg-default-300"
                }`}
                title={statusDisplay.text}
              />
              <button
                aria-haspopup={selectMode ? undefined : "dialog"}
                aria-pressed={selectMode ? selected : undefined}
                className="table-name"
                type="button"
              >
                {forward.name}
              </button>
            </div>
          </td>
        )}
        {first && (
          <td
            className="max-w-[10rem] truncate px-3 py-2.5 text-muted-data"
            rowSpan={rowSpan}
          >
            {forward.tunnelName || UNCATEGORIZED_FORWARD_TUNNEL_NAME}
          </td>
        )}
        <ForwardLatencyTableCells forward={forward} row={group} />
        {first && (
          <td
            className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-foreground"
            rowSpan={rowSpan}
          >
            {getForwardFlowText(forward.inFlow, forward.outFlow)}
          </td>
        )}
        {first && !selectMode && (
          <td
            className="whitespace-nowrap px-3 py-2.5 text-right"
            rowSpan={rowSpan}
            onClick={(event) => event.stopPropagation()}
          >
            {canToggle ? (
              <Switch
                aria-label={`启用${forward.name}`}
                isSelected={Boolean(forward.serviceRunning)}
                size="sm"
                onValueChange={() => void onToggleService(forward)}
              />
            ) : (
              <span className="text-muted-data">{statusDisplay.text}</span>
            )}
          </td>
        )}
      </tr>
    );
  });
}

export function ForwardCompactListView({
  forwards,
  sortableForwardIds,
  sensors,
  selectMode,
  selectedIds,
  onDragEnd,
  onOpenSheet,
  onToggleSelect,
  onToggleService,
}: {
  forwards: Forward[];
  sortableForwardIds: number[];
  sensors: SensorDescriptor<SensorOptions>[];
  selectMode: boolean;
  selectedIds: Set<number>;
  onDragEnd: (event: DragEndEvent) => void;
  onOpenSheet: (forwardId: number) => void;
  onToggleSelect: (forwardId: number) => void;
  onToggleService: (forward: Forward) => Promise<void>;
}) {
  return (
    <DndContext
      collisionDetection={pointerWithin}
      sensors={sensors}
      onDragEnd={onDragEnd}
    >
      <SortableContext
        items={sortableForwardIds}
        strategy={rectSortingStrategy}
      >
        <ListGroup>
          {forwards.map((forward) => (
            <ForwardSortableListRow
              key={forward.id}
              forward={forward}
              selectMode={selectMode}
              selected={selectedIds.has(forward.id)}
              showTunnel={true}
              onOpenSheet={onOpenSheet}
              onToggleSelect={onToggleSelect}
              onToggleService={onToggleService}
            />
          ))}
        </ListGroup>
      </SortableContext>
    </DndContext>
  );
}

export function ForwardGroupedListView({
  groupedForwards,
  collapsedTunnelGroups,
  sensors,
  selectMode,
  selectedIds,
  onDragEnd,
  onToggleGroupCollapsed,
  onOpenSheet,
  onToggleSelect,
  onToggleService,
}: {
  groupedForwards: ForwardTunnelGroup[];
  collapsedTunnelGroups: ForwardGroupCollapsedMap;
  sensors: SensorDescriptor<SensorOptions>[];
  selectMode: boolean;
  selectedIds: Set<number>;
  onDragEnd: (event: DragEndEvent) => void;
  onToggleGroupCollapsed: (tunnelKey: string) => void;
  onOpenSheet: (forwardId: number) => void;
  onToggleSelect: (forwardId: number) => void;
  onToggleService: (forward: Forward) => Promise<void>;
}) {
  return (
    <div className="space-y-5 pt-1 sm:space-y-4">
      <DndContext
        collisionDetection={pointerWithin}
        sensors={sensors}
        onDragEnd={onDragEnd}
      >
        <SortableContext
          items={groupedForwards.map((tunnel) =>
            buildTunnelGroupSortableId(tunnel.tunnelKey),
          )}
          strategy={verticalListSortingStrategy}
        >
          <div className="space-y-1.5 sm:divide-y sm:divide-divider">
            {groupedForwards.map((tunnel) => (
              <SortableTunnelGroup
                key={`group-${tunnel.tunnelKey}`}
                collapsed={
                  collapsedTunnelGroups[
                    buildTunnelGroupCollapseKey(tunnel.tunnelKey)
                  ] === true
                }
                sensors={sensors}
                tunnel={tunnel}
                onDragEnd={onDragEnd}
                onToggleCollapsed={() =>
                  onToggleGroupCollapsed(tunnel.tunnelKey)
                }
              >
                {tunnel.items.map((forward) => (
                  <ForwardSortableListRow
                    key={forward.id}
                    forward={forward}
                    selectMode={selectMode}
                    selected={selectedIds.has(forward.id)}
                    showTunnel={false}
                    onOpenSheet={onOpenSheet}
                    onToggleSelect={onToggleSelect}
                    onToggleService={onToggleService}
                  />
                ))}
              </SortableTunnelGroup>
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
