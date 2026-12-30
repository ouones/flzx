import type { ReactNode } from "react";
import type { Forward } from "@/pages/forward/types";
import type { PortLinkMarkerInfo } from "@/pages/forward/port-link";
import type { ForwardPathImpact } from "@/pages/forward/path-view";

import { useEffect, useState } from "react";

import { ActionSheet } from "@/components/action-sheet";
import { formatDate } from "@/components/page-kit";
import {
  TrafficAmounts,
  TrafficHistoryPanel,
} from "@/components/traffic-history";
import {
  formatInAddress,
  hasMultipleAddresses,
  splitForwardTargets,
} from "@/pages/forward/address";
import { AddressLine, AddressLines } from "@/pages/forward/address-flags";
import {
  getStatusDisplay,
  getStrategyDisplay,
  hasForwardFlow,
} from "@/pages/forward/forward-views";
import { UNCATEGORIZED_FORWARD_TUNNEL_NAME } from "@/pages/forward/grouping";
import { ForwardLatencyDetails } from "@/pages/forward/segment-latency-view";

export interface ForwardTargetIxState {
  target: string;
  ixEntry: boolean;
}

export interface ForwardActionSheetProps {
  forward: Forward | null;
  targetIxStates?: ForwardTargetIxState[];
  onToggleIxEntry?: (
    forward: Forward,
    target: string,
    ixEntry: boolean,
  ) => Promise<void> | void;
  onClose: () => void;
  onEdit: (forward: Forward) => void;
  onToggleService: (forward: Forward) => Promise<void>;
  onDiagnose: (forward: Forward) => Promise<void>;
  onShowAddressModal: (
    addressString: string,
    port: number | null,
    title: string,
    locations?: Record<string, import("@/lib/regions").GeoLocation>,
  ) => void;
  onCopyToClipboard: (text: string, label?: string) => Promise<void>;
  onResetFlow: (forward: Forward) => void;
  onDelete: (forward: Forward) => void;
  onMarkPortLink?: (forward: Forward) => void;
  portLinks?: PortLinkMarkerInfo[];
  onUnmarkPortLink?: (marker: PortLinkMarkerInfo) => void;
  pathImpact?: ForwardPathImpact;
}

/** Detail drawer and per-rule action sheet for a single forward rule. */
export function ForwardActionSheet({
  forward,
  targetIxStates,
  onToggleIxEntry,
  onClose,
  onEdit,
  onToggleService,
  onDiagnose,
  onShowAddressModal,
  onCopyToClipboard,
  onResetFlow,
  onDelete,
  onMarkPortLink,
  portLinks = [],
  onUnmarkPortLink,
  pathImpact,
}: ForwardActionSheetProps) {
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);

  useEffect(() => {
    setPendingTarget(null);
  }, [forward?.id]);

  const configuredTargets = forward
    ? splitForwardTargets(forward.remoteAddr)
    : [];
  const targetStates =
    targetIxStates && targetIxStates.length > 0
      ? targetIxStates
      : configuredTargets.map((target) => ({ target, ixEntry: false }));
  const showPathImpact = Boolean(
    pathImpact?.entries.length &&
      (pathImpact.scope === "visible" ||
        pathImpact.entries.some((item) => item.upstreamEntries.length > 0)),
  );
  const toggleIxEntry = async (target: string, ixEntry: boolean) => {
    if (!forward || !onToggleIxEntry || pendingTarget) return;
    setPendingTarget(target);
    try {
      await onToggleIxEntry(forward, target, ixEntry);
    } finally {
      setPendingTarget(null);
    }
  };

  const rows: Array<[string, ReactNode]> = forward
    ? ([
        [
          "入口",
          <AddressLines
            key="entry"
            locations={forward.addressGeo}
            port={forward.inPort}
            value={forward.inIp}
          />,
        ],
        [
          "目标",
          targetStates.length > 0 ? (
            <div
              key="target"
              className="flex min-w-0 max-w-full flex-col items-end gap-1.5"
            >
              {targetStates.map((item, index) => (
                <div
                  key={`${item.target}-${index}`}
                  className="flex max-w-full flex-wrap items-center justify-end gap-1.5"
                  data-testid="forward-target-row"
                >
                  <AddressLine
                    entry={item.target}
                    locations={forward.addressGeo}
                    port={null}
                  />
                  {onToggleIxEntry && (
                    <button
                      aria-label={`${item.ixEntry ? "取消" : "标记"} IX 入口 ${item.target}`}
                      aria-pressed={item.ixEntry}
                      className={`shrink-0 rounded-md border px-2 py-0.5 text-[0.7rem] transition-colors disabled:cursor-wait disabled:opacity-60 ${
                        item.ixEntry
                          ? "border-primary/50 bg-primary/5 text-primary"
                          : "border-divider text-default-600 hover:bg-default-100"
                      }`}
                      data-testid="forward-target-ix-toggle"
                      disabled={pendingTarget === item.target}
                      type="button"
                      onClick={() =>
                        void toggleIxEntry(item.target, !item.ixEntry)
                      }
                    >
                      {pendingTarget === item.target
                        ? "保存中..."
                        : item.ixEntry
                          ? "取消 IX 入口"
                          : "标记 IX 入口"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <AddressLines
              key="target"
              locations={forward.addressGeo}
              port={null}
              value={forward.remoteAddr}
            />
          ),
        ],
        ["隧道", forward.tunnelName || UNCATEGORIZED_FORWARD_TUNNEL_NAME],
        hasMultipleAddresses(forward.remoteAddr)
          ? ["策略", getStrategyDisplay(forward.strategy).text]
          : null,
        [
          "上传 / 下载",
          <TrafficAmounts
            key="traffic"
            inFlow={forward.inFlow}
            outFlow={forward.outFlow}
          />,
        ],
        formatDate(forward.createdTime, true)
          ? ["创建时间", formatDate(forward.createdTime, true)]
          : null,
      ].filter(Boolean) as Array<[string, ReactNode]>)
    : [];

  return (
    <ActionSheet
      actions={
        !forward
          ? []
          : [
              {
                key: "edit",
                label: "编辑",
                color: "primary" as const,
                onPress: () => onEdit(forward),
              },
              {
                key: "toggle",
                label: forward.serviceRunning ? "暂停" : "启用",
                disabled: forward.status !== 1 && forward.status !== 0,
                onPress: () => onToggleService(forward),
              },
              {
                key: "diagnose",
                label: "诊断",
                onPress: () => onDiagnose(forward),
              },
              ...(onMarkPortLink
                ? [
                    {
                      key: "mark-port-link",
                      label: "标记端口已互联",
                      onPress: () => onMarkPortLink(forward),
                    },
                  ]
                : []),
              {
                key: "copy-in",
                label: "复制入口",
                disabled: !formatInAddress(forward.inIp, forward.inPort),
                onPress: () =>
                  onShowAddressModal(
                    forward.inIp,
                    forward.inPort,
                    "入口端口",
                    forward.addressGeo,
                  ),
              },
              {
                key: "copy-target",
                label: "复制目标",
                disabled: !forward.remoteAddr,
                onPress: () =>
                  onShowAddressModal(
                    forward.remoteAddr,
                    null,
                    "目标地址",
                    forward.addressGeo,
                  ),
              },
              {
                key: "copy-name",
                label: "复制名称",
                onPress: () => onCopyToClipboard(forward.name, "规则名"),
              },
              {
                key: "reset-flow",
                label: "重置流量",
                disabled: !hasForwardFlow(forward),
                onPress: () => onResetFlow(forward),
              },
              {
                key: "delete",
                label: "删除",
                color: "danger" as const,
                onPress: () => onDelete(forward),
              },
            ]
      }
      isOpen={Boolean(forward)}
      subtitle={forward && getStatusDisplay(forward.status).text}
      title={forward?.name ?? ""}
      onClose={onClose}
    >
      {forward && (
        <div className="space-y-2 text-sm">
          {showPathImpact && pathImpact && (
            <div
              className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-2 text-xs"
              data-testid="forward-action-impact"
            >
              <div className="font-medium">
                {pathImpact.scope === "visible" ? "可见影响范围" : "影响范围"}
              </div>
              {pathImpact.scope === "visible" && (
                <p className="text-muted-data">
                  仅列出当前账号可见的规则；未列出的上游可能不可见。
                </p>
              )}
              {pathImpact.entries.map(({ entry, upstreamEntries }) => (
                <div key={entry.entryId} className="space-y-1">
                  <div className="font-medium">
                    {entry.nodeName} · {entry.address}
                  </div>
                  {upstreamEntries.length > 0 ? (
                    <>
                      <div className="text-muted-data">
                        {pathImpact.scope === "visible"
                          ? "可见上游入口"
                          : "上游入口"}
                        ：{upstreamEntries.length}
                      </div>
                      <ul className="space-y-0.5 pl-2 text-muted-data">
                        {upstreamEntries.map((item) => (
                          <li key={item.entryId} className="truncate">
                            {item.nodeName} · {item.address} ·{" "}
                            {item.forwardName}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <div className="text-muted-data">
                      {pathImpact.scope === "visible"
                        ? "当前账号可见范围内未发现上游入口"
                        : "未发现上游入口"}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3">
              <span className="shrink-0 text-muted-data">{k}</span>
              <span className="min-w-0 whitespace-pre-line text-right text-[0.8125rem] leading-5 tabular-nums [overflow-wrap:anywhere]">
                {v}
              </span>
            </div>
          ))}
          <ForwardLatencyDetails forwardId={forward.id} />
          {portLinks.length > 0 && (
            <div
              className="mt-3 space-y-2 rounded-lg border border-dashed border-primary/40 bg-primary/5 p-2"
              data-testid="forward-port-links"
            >
              <div className="text-xs font-medium">端口互联标记</div>
              {portLinks.map((marker) => (
                <div
                  key={marker.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">
                      端口已互联
                    </div>
                    <div className="break-all font-mono text-[0.7rem] text-muted-data">
                      {marker.upstreamTarget} → {marker.downstreamAddress}
                    </div>
                  </div>
                  {onUnmarkPortLink && (
                    <button
                      className="shrink-0 rounded-md border border-danger/40 px-2 py-0.5 text-[0.7rem] text-danger hover:bg-danger/5"
                      type="button"
                      onClick={() => onUnmarkPortLink(marker)}
                    >
                      解除标记
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <TrafficHistoryPanel
            active={Boolean(forward)}
            objectId={forward.id}
            scope="forward"
          />
        </div>
      )}
    </ActionSheet>
  );
}
