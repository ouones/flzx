import type { ReactNode } from "react";
import type { Forward } from "@/pages/forward/types";
import type { PortLinkMarkerInfo } from "@/pages/forward/port-link";

import { ActionSheet } from "@/components/action-sheet";
import { formatDate } from "@/components/page-kit";
import { formatInAddress, hasMultipleAddresses } from "@/pages/forward/address";
import { AddressLines } from "@/pages/forward/address-flags";
import {
  getForwardFlowText,
  getStatusDisplay,
  getStrategyDisplay,
  hasForwardFlow,
} from "@/pages/forward/forward-views";
import { UNCATEGORIZED_FORWARD_TUNNEL_NAME } from "@/pages/forward/grouping";
import { ForwardLatencyDetails } from "@/pages/forward/segment-latency-view";

export interface ForwardActionSheetProps {
  forward: Forward | null;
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
}

/** Detail drawer and per-rule action sheet for a single forward rule. */
export function ForwardActionSheet({
  forward,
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
}: ForwardActionSheetProps) {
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
          <AddressLines
            key="target"
            locations={forward.addressGeo}
            port={null}
            value={forward.remoteAddr}
          />,
        ],
        ["隧道", forward.tunnelName || UNCATEGORIZED_FORWARD_TUNNEL_NAME],
        hasMultipleAddresses(forward.remoteAddr)
          ? ["策略", getStrategyDisplay(forward.strategy).text]
          : null,
        forward.rawInFlow != null
          ? [
              "原始流量",
              getForwardFlowText(forward.rawInFlow, forward.rawOutFlow),
            ]
          : null,
        ["计费流量", getForwardFlowText(forward.inFlow, forward.outFlow)],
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
                label: "流量清零",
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
        </div>
      )}
    </ActionSheet>
  );
}
