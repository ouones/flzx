import type {
  NetworkSegmentApiItem,
  NetworkSnapshotApiData,
} from "@/api/types";
import type {
  MergedPathLayout,
  MergedPathSource,
  PathBranch,
  PathFlowItem,
  PathFlowNode,
  PathNodeGroup,
  PathRuleEntry,
} from "@/pages/forward/path-view";
import type { PortLinkMarkerInfo } from "@/pages/forward/port-link";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link2 } from "lucide-react";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";
import {
  buildLinearPath,
  buildMergedPath,
  buildPathModel,
  canRenderLinearPathWide,
  canRenderMergedPathWide,
  flowNodeKind,
  formatHostPort,
  limitPathModel,
  traceDownstream,
  traceUpstream,
} from "@/pages/forward/path-view";
import { buildSegmentLatencyItem } from "@/pages/forward/segment-latency";
import { MAX_RENDERED_SEGMENTS } from "@/lib/render-limit";
import { SegmentLatencyControl } from "@/pages/forward/segment-latency-view";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { copyWithToast } from "@/utils/clipboard";

const MAX_MERGED_SOURCES = 4;

interface NetworkPathViewProps {
  snapshot: NetworkSnapshotApiData;
  onOpenSheet: (forwardId: number) => void;
  filterForwardIds?: Set<number>;
  onUnmarkPortLink?: (marker: PortLinkMarkerInfo) => void;
}

interface EntryLabelInfo {
  entryId: string;
  forwardId: number;
  nodeName: string;
  address: string;
  forwardName: string;
}

interface ManualLinkIndicatorProps {
  marker?: PortLinkMarkerInfo;
  upstreamAddress: string;
  downstreamAddress: string;
  onUnmark?: (marker: PortLinkMarkerInfo) => void;
  compact?: boolean;
  inline?: boolean;
  orientation?: "horizontal" | "vertical";
}

function ManualLinkIndicator({
  marker,
  upstreamAddress,
  downstreamAddress,
  onUnmark,
  compact = false,
  inline = false,
  orientation = "horizontal",
}: ManualLinkIndicatorProps) {
  const [open, setOpen] = useState(false);
  const vertical = orientation === "vertical";
  const direction = `${upstreamAddress || marker?.upstreamTarget || "-"} → ${downstreamAddress || marker?.downstreamAddress || "-"}`;
  const control = (
    <button
      aria-expanded={open}
      aria-label={`端口已互联 ${direction}`}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-[0.7rem] font-normal text-muted-data transition-colors hover:bg-default-100 hover:text-default-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="network-manual-link"
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        setOpen((current) => !current);
      }}
    >
      <Link2 aria-hidden="true" className="h-3 w-3" />
      <span>端口已互联</span>
    </button>
  );
  const detail = open && (
    <div
      aria-label="端口互联详情"
      className="mt-1.5 w-full min-w-0 rounded-lg border border-dashed border-primary/40 bg-primary/5 px-2.5 py-2 text-[0.7rem] text-default-700"
      data-testid="network-manual-link-detail"
      role="region"
    >
      <div className="font-medium text-foreground">端口已互联</div>
      <div className="mt-0.5 break-all font-mono text-[0.6875rem]">
        {direction}
      </div>
      <div className="mt-0.5 text-muted-data">
        此段转发由外部服务提供，已手动标记。
      </div>
      {onUnmark && marker && (
        <button
          className="mt-1.5 rounded-md border border-danger/40 px-2 py-0.5 text-[0.6875rem] text-danger hover:bg-danger/5"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onUnmark(marker);
          }}
        >
          解除标记
        </button>
      )}
    </div>
  );

  if (inline) {
    return (
      <div className="w-full min-w-0" data-testid="network-manual-connector">
        <div className="flex min-w-0 items-center justify-center text-[0.7rem] text-muted-data">
          {control}
        </div>
        {detail}
      </div>
    );
  }

  return (
    <div
      className={compact ? "w-full min-w-0" : "mt-2 w-full min-w-0"}
      data-testid="network-manual-connector"
    >
      <div
        className={`relative flex ${vertical ? "h-12" : "h-8"} w-full min-w-0 items-center justify-center text-[0.7rem] text-muted-data ${vertical ? "flex-col" : ""}`}
      >
        <span
          aria-hidden="true"
          className={
            vertical
              ? "absolute bottom-0 left-1/2 top-0 -translate-x-1/2 border-l border-dashed border-muted-data/60"
              : "absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-dashed border-muted-data/60"
          }
        />
        <span className="relative z-10 rounded-md bg-content1 p-0.5">
          {control}
        </span>
        <svg
          aria-hidden="true"
          className={
            vertical
              ? "absolute bottom-0 left-1/2 h-2 w-2 -translate-x-1/2 text-muted-data/60"
              : "absolute right-0 top-1/2 h-2 w-2 -translate-y-1/2 text-muted-data/60"
          }
          fill="none"
          viewBox="0 0 8 8"
        >
          <path
            d={vertical ? "M1 1 4 7 7 1" : "M1 1 7 4 1 7"}
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
        </svg>
      </div>
      {detail}
    </div>
  );
}

interface SelectionTrace {
  entryId: string;
  upstreamEntries: EntryLabelInfo[];
  downstreamEntries: EntryLabelInfo[];
  downstreamSegments: NetworkSegmentApiItem[];
}

function entryAddress(segment: NetworkSegmentApiItem): string {
  return formatHostPort(segment.entry.ip, segment.entry.port);
}

function GeoFlag({
  code,
  source,
  className = "",
}: {
  code?: string;
  source?: string;
  className?: string;
}) {
  if (code) return <CountryFlag className={className} code={code} />;
  if (source === "private" || source === "unknown") {
    return (
      <span className={`text-[0.7rem] text-muted-data ${className}`}>
        {source === "private" ? "内网" : "未知地区"}
      </span>
    );
  }

  return null;
}

export function NetworkPathView({
  snapshot,
  onOpenSheet,
  filterForwardIds,
  onUnmarkPortLink,
}: NetworkPathViewProps) {
  const { t: tr } = useI18n();
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const pathViewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = pathViewRef.current;

    if (!element) return;

    const measure = () => {
      const component =
        element.querySelector<HTMLElement>(
          '[data-testid="network-path-body"]',
        ) ??
        element.querySelector<HTMLElement>(
          '[data-testid="network-path-component"]',
        );

      if (!component) {
        setContainerWidth(0);

        return;
      }

      const style = window.getComputedStyle(component);
      const horizontalPadding =
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight);

      setContainerWidth(component.clientWidth - horizontalPadding);
    };

    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);

      return () => window.removeEventListener("resize", measure);
    }

    const observer = new ResizeObserver(measure);

    observer.observe(element);

    return () => observer.disconnect();
  }, [snapshot]);
  const stageLabels: Record<PathNodeGroup["stage"], string> = {
    entry: tr("入口"),
    relay: tr("中转"),
    landing: tr("落地"),
    direct: tr("入口 → 落地"),
    pending: tr("待确认"),
    cycle: tr("循环"),
  };

  const model = useMemo(
    () => buildPathModel(snapshot, { filterForwardIds }),
    [snapshot, filterForwardIds],
  );

  const { renderedModel, hiddenRuleCount } = useMemo(() => {
    const limited = limitPathModel(
      model,
      MAX_RENDERED_SEGMENTS,
      filterForwardIds,
    );

    return {
      renderedModel: limited.model,
      hiddenRuleCount: limited.hiddenRuleCount,
    };
  }, [filterForwardIds, model]);

  const entryInfoById = useMemo(() => {
    const map = new Map<string, EntryLabelInfo>();

    for (const seg of snapshot.segments ?? []) {
      if (!map.has(seg.entry.id)) {
        map.set(seg.entry.id, {
          entryId: seg.entry.id,
          forwardId: seg.forwardId,
          nodeName: seg.entry.nodeName,
          address: entryAddress(seg),
          forwardName: seg.forwardName,
        });
      }
    }

    return map;
  }, [snapshot.segments]);

  const segmentById = useMemo(() => {
    const map = new Map<string, NetworkSegmentApiItem>();

    for (const seg of snapshot.segments ?? []) map.set(seg.id, seg);

    return map;
  }, [snapshot.segments]);

  const sharedCountByEntry = useMemo(() => {
    const entryBySegment = new Map<string, string>();

    for (const segment of snapshot.segments ?? []) {
      entryBySegment.set(segment.id, segment.entry.id);
    }

    const upstreamByEntry = new Map<string, Set<string>>();

    for (const link of snapshot.links ?? []) {
      const upstreamEntry =
        entryBySegment.get(link.upstreamSegmentId) ?? link.upstreamSegmentId;
      const upstream = upstreamByEntry.get(link.entryId) ?? new Set<string>();

      upstream.add(upstreamEntry);
      upstreamByEntry.set(link.entryId, upstream);
    }

    const counts = new Map<string, number>();

    for (const [entryId, upstream] of upstreamByEntry) {
      counts.set(entryId, upstream.size);
    }

    return counts;
  }, [snapshot.links, snapshot.segments]);

  const selection = useMemo<SelectionTrace | null>(() => {
    if (!selectedEntryId) return null;
    const upstream = traceUpstream(snapshot, selectedEntryId);
    const downstream = traceDownstream(snapshot, selectedEntryId);

    return {
      entryId: selectedEntryId,
      upstreamEntries: upstream.entryIds
        .map((id) => entryInfoById.get(id))
        .filter((item): item is EntryLabelInfo => Boolean(item)),
      downstreamEntries: downstream.entryIds
        .map((id) => entryInfoById.get(id))
        .filter((item): item is EntryLabelInfo => Boolean(item)),
      downstreamSegments: downstream.segmentIds
        .map((id) => segmentById.get(id))
        .filter((item): item is NetworkSegmentApiItem => Boolean(item)),
    };
  }, [entryInfoById, segmentById, selectedEntryId, snapshot]);

  const downstreamSegmentIds = useMemo(
    () => new Set(selection?.downstreamSegments.map((seg) => seg.id) ?? []),
    [selection],
  );
  const downstreamEntryIds = useMemo(
    () => new Set(selection?.downstreamEntries.map((e) => e.entryId) ?? []),
    [selection],
  );
  const upstreamEntryIds = useMemo(
    () => new Set(selection?.upstreamEntries.map((e) => e.entryId) ?? []),
    [selection],
  );

  const entryCount = useMemo(
    () => new Set((snapshot.segments ?? []).map((seg) => seg.entry.id)).size,
    [snapshot.segments],
  );

  const visibleRuleCount = useMemo(() => {
    if (!filterForwardIds) return model.totalRules;
    const ids = new Set<number>();

    for (const component of model.components) {
      for (const level of component.levels) {
        for (const group of level.groups) {
          for (const member of group.members) {
            if (filterForwardIds.has(member.forwardId)) {
              ids.add(member.forwardId);
            }
          }
        }
      }
    }

    return ids.size;
  }, [filterForwardIds, model]);
  const hasFilter = Boolean(filterForwardIds);

  const toggleEntry = (entryId: string) => {
    setSelectedEntryId((current) => (current === entryId ? null : entryId));
  };
  const copyAddress = (address: string) => {
    if (address) void copyWithToast(address, tr("已复制地址"));
  };

  const targetTypeLabel = (managed: boolean) => (
    <Chip
      className="shrink-0 font-sans"
      color="default"
      data-testid="network-branch-target-type"
      size="sm"
      variant="flat"
    >
      {managed ? tr("服务器") : tr("外部节点")}
    </Chip>
  );

  const targetIxEntryLabel = (ixEntry: boolean) =>
    ixEntry ? (
      <Chip
        className="shrink-0 font-sans"
        color="primary"
        data-testid="network-branch-target-ix"
        size="sm"
        variant="flat"
      >
        {tr("IX 入口")}
      </Chip>
    ) : null;

  const manualMarker = (
    upstream: PathRuleEntry,
    downstream: PathRuleEntry,
    branch: PathBranch,
  ): PortLinkMarkerInfo | undefined => {
    if (branch.markerId == null) return undefined;
    const downstreamInfo = entryInfoById.get(downstream.entryId);

    return {
      id: branch.markerId,
      upstreamForwardId: branch.upstreamForwardId ?? upstream.forwardId,
      downstreamForwardId: downstreamInfo?.forwardId ?? downstream.forwardId,
      upstreamForwardName: upstream.forwardName,
      downstreamForwardName:
        downstreamInfo?.forwardName ?? downstream.forwardName,
      upstreamTarget:
        branch.upstreamTarget || branch.targetAddress || branch.targetLabel,
      downstreamEntryId: downstream.entryId,
      downstreamAddress:
        downstreamInfo?.address ||
        formatHostPort(downstream.entry.ip, downstream.entry.port),
    };
  };

  const renderRule = (member: PathRuleEntry, options: { inCycle: boolean }) => {
    const selected = selectedEntryId === member.entryId;
    const sharedCount = sharedCountByEntry.get(member.entryId) ?? 0;
    const isUpstreamRelated = upstreamEntryIds.has(member.entryId);
    const isDownstreamRelated = downstreamEntryIds.has(member.entryId);
    const cardClass = [
      "rounded-xl border bg-content1 p-3 transition-shadow",
      member.offline ? "border-danger/40" : "border-divider",
      member.paused ? "border-dashed" : "",
      selected ? "ring-2 ring-primary" : "",
      !selected && isDownstreamRelated ? "ring-1 ring-primary/50" : "",
      !selected && isUpstreamRelated ? "ring-1 ring-warning/60" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const firstBranch = member.branches[0];
    const targetCount = firstBranch?.segment.target.count ?? 1;
    const udpOnly =
      !member.branches.some((b) => b.segment.tcpSupported) &&
      member.branches.some(
        (b) =>
          b.segment.protocols.length === 1 && b.segment.protocols[0] === "udp",
      );
    const cardSelectedPanel = selected && selection;

    return (
      <div
        key={member.entryId}
        className={cardClass}
        data-entry-id={member.entryId}
        data-forward-id={member.forwardId}
        data-testid="network-rule-card"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <button
              aria-expanded={selected}
              aria-label={`追踪入口 ${member.entry.nodeName} ${formatHostPort(member.entry.ip, member.entry.port)}`}
              className="flex min-w-0 flex-wrap items-center gap-1.5 text-left"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                toggleEntry(member.entryId);
              }}
            >
              <span className="truncate text-[0.8125rem] font-medium">
                {member.entry.nodeName}
              </span>
              <GeoFlag
                code={member.entry.countryCode}
                source={member.entry.countrySource}
              />
              {member.offline && (
                <Chip color="danger" size="sm" variant="flat">
                  {tr("离线")}
                </Chip>
              )}
              {member.paused && (
                <Chip color="default" size="sm" variant="flat">
                  {tr("暂停")}
                </Chip>
              )}
            </button>
            <button
              aria-label={`复制地址 ${formatHostPort(member.entry.ip, member.entry.port)}`}
              className="mt-0.5 block max-w-full break-all text-left font-mono text-xs tabular-nums text-muted-data hover:text-foreground"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                copyAddress(formatHostPort(member.entry.ip, member.entry.port));
              }}
            >
              {formatHostPort(member.entry.ip, member.entry.port)}
            </button>
          </div>
          <button
            aria-label={`查看${member.forwardName}详情`}
            className="shrink-0 rounded-md px-2 py-1 text-xs text-default-600 hover:bg-default-100 hover:text-foreground"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenSheet(member.forwardId);
            }}
          >
            {tr("详情")}
          </button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button
            aria-label={`打开规则 ${member.forwardName}`}
            className="min-w-0 truncate text-left text-[0.875rem] font-medium hover:underline"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenSheet(member.forwardId);
            }}
          >
            {member.forwardName}
          </button>
          {sharedCount > 1 && (
            <Chip color="primary" size="sm" variant="flat">
              {tr("共享规则")}
            </Chip>
          )}
          {member.isBranching && (
            <>
              <Chip color="secondary" size="sm" variant="flat">
                {member.strategyLabel}
              </Chip>
              <span className="text-xs text-muted-data">
                {tr("{count} 个候选去向", { count: targetCount })}
              </span>
            </>
          )}
          {udpOnly && (
            <Chip color="warning" size="sm" variant="flat">
              {tr("仅 UDP")}
            </Chip>
          )}
          {member.branches.some((b) => b.cycleTarget) && (
            <Chip color="warning" size="sm" variant="flat">
              {tr("循环")}
            </Chip>
          )}
          {member.branches.some((b) => b.pending) && (
            <Chip color="warning" size="sm" variant="flat">
              {tr("待确认")}
            </Chip>
          )}
        </div>

        <div className="mt-2 space-y-1.5">
          {member.branches.map((branch) => {
            const highlighted = downstreamSegmentIds.has(branch.segment.id);
            const latencyItem = buildSegmentLatencyItem(
              snapshot,
              branch.segment,
            );

            return (
              <div
                key={branch.segment.id}
                className={[
                  "block w-full rounded-lg border px-2 py-1.5 text-left text-xs transition-colors hover:bg-default-50",
                  branch.dashed
                    ? "border-dashed border-warning/70"
                    : "border-divider",
                  highlighted ? "border-primary/50 bg-primary/5" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-segment-id={branch.segment.id}
                data-testid="network-branch"
              >
                <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
                  <div className="min-w-0 flex-auto">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 font-mono text-[0.75rem] text-foreground">
                      <GeoFlag
                        code={branch.segment.target.countryCode}
                        source={branch.segment.target.countrySource}
                      />
                      <button
                        aria-label={`复制地址 ${branch.targetAddress || branch.targetLabel}`}
                        className="min-w-0 max-w-full break-all text-left hover:text-primary"
                        data-testid="network-branch-target"
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          copyAddress(
                            branch.targetAddress || branch.targetLabel,
                          );
                        }}
                      >
                        {branch.targetLabel || branch.targetAddress || "-"}
                      </button>
                      {targetTypeLabel(branch.targetManaged)}
                      {targetIxEntryLabel(branch.ixEntry)}
                    </div>
                    {branch.downstreamNodeName && (
                      <div className="truncate text-[0.7rem] text-muted-data">
                        {tr("接续 {name}", {
                          name: branch.downstreamNodeName,
                        })}
                      </div>
                    )}
                  </div>
                  <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {branch.pending && (
                      <Chip color="warning" size="sm" variant="flat">
                        {branch.segment.linkState === "unresolved"
                          ? tr("地址无效")
                          : tr("待确认")}
                      </Chip>
                    )}
                    {branch.cycleTarget && (
                      <Chip color="warning" size="sm" variant="flat">
                        {tr("循环")}
                      </Chip>
                    )}
                    {branch.offline && (
                      <Chip color="danger" size="sm" variant="flat">
                        {tr("离线")}
                      </Chip>
                    )}
                    <SegmentLatencyControl compact item={latencyItem} />
                  </div>
                </div>
                {branch.manual &&
                  branch.downstreamEntryId &&
                  (() => {
                    const downstreamInfo = entryInfoById.get(
                      branch.downstreamEntryId,
                    );
                    const upstreamAddress =
                      branch.upstreamTarget ||
                      branch.targetAddress ||
                      branch.targetLabel;
                    const downstreamAddress =
                      downstreamInfo?.address || branch.downstreamEntryId;
                    const marker: PortLinkMarkerInfo | undefined =
                      branch.markerId == null
                        ? undefined
                        : {
                            id: branch.markerId,
                            upstreamForwardId:
                              branch.upstreamForwardId ?? member.forwardId,
                            downstreamForwardId: downstreamInfo?.forwardId ?? 0,
                            upstreamForwardName: member.forwardName,
                            downstreamForwardName: downstreamInfo?.forwardName,
                            upstreamTarget: upstreamAddress,
                            downstreamEntryId: branch.downstreamEntryId!,
                            downstreamAddress,
                          };

                    return (
                      <ManualLinkIndicator
                        downstreamAddress={downstreamAddress}
                        marker={marker}
                        upstreamAddress={upstreamAddress}
                        onUnmark={onUnmarkPortLink}
                      />
                    );
                  })()}
              </div>
            );
          })}
        </div>

        {cardSelectedPanel && (
          <div
            className="mt-2 space-y-1.5 rounded-lg bg-default-50 p-2 text-xs text-default-700"
            data-testid="network-impact-panel"
          >
            <div>
              <span className="font-medium">{tr("影响范围")}：</span>
              {selection.upstreamEntries.length === 0 ? (
                <span className="text-muted-data">{tr("无可见上游")}</span>
              ) : (
                <span className="text-muted-data">
                  {tr("{count} 条上游入口", {
                    count: selection.upstreamEntries.length,
                  })}
                </span>
              )}
            </div>
            {selection.upstreamEntries.length > 0 && (
              <ul className="space-y-0.5 pl-2">
                {selection.upstreamEntries.map((item) => (
                  <li key={item.entryId} className="truncate">
                    {item.nodeName} · {item.address} · {item.forwardName}
                  </li>
                ))}
              </ul>
            )}
            <div>
              <span className="font-medium">{tr("后续去向")}：</span>
              {selection.downstreamEntries.length === 0 ? (
                <span className="text-muted-data">
                  {tr("当前入口之后没有更多规则")}
                </span>
              ) : (
                <span className="text-muted-data">
                  {tr("{count} 条下游入口", {
                    count: selection.downstreamEntries.length,
                  })}
                </span>
              )}
            </div>
            {selection.downstreamEntries.length > 0 && (
              <ul className="space-y-0.5 pl-2">
                {selection.downstreamEntries.map((item) => (
                  <li key={item.entryId} className="truncate">
                    {item.nodeName} · {item.address} · {item.forwardName}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {options.inCycle && member.branches.every((b) => !b.cycleTarget) && (
          <div className="mt-2 text-[0.7rem] text-muted-data">
            {tr("循环成员，仍可打开规则详情操作")}
          </div>
        )}
      </div>
    );
  };

  const renderContextRule = (member: PathRuleEntry) => (
    <div
      key={member.entryId}
      className="rounded-lg border border-dashed border-divider/80 px-2.5 py-1.5 text-[0.7rem] text-muted-data"
      data-testid="network-context-rule"
    >
      <span className="block truncate font-medium text-default-700">
        {member.forwardName}
      </span>
      <span className="block truncate">
        {member.entry.nodeName} ·{" "}
        {formatHostPort(member.entry.ip, member.entry.port)}
        {" · "}
        {tr("路径上下文")}
      </span>
    </div>
  );

  const renderFlowNode = (
    node: PathFlowNode,
    index: number,
    orientation: "horizontal" | "vertical",
  ) => {
    const member = node.member;
    const branch = node.branch;
    const selected = Boolean(
      node.traceEntryId && selectedEntryId === node.traceEntryId,
    );
    const isUpstreamRelated = Boolean(
      node.entryId && upstreamEntryIds.has(node.entryId),
    );
    const isDownstreamRelated = Boolean(
      node.entryId && downstreamEntryIds.has(node.entryId),
    );
    const kind = flowNodeKind(node);
    const nodeClass = [
      "min-w-0 rounded-lg border px-2.5 py-2 transition-shadow",
      kind === "server" ? "bg-content1 shadow-sm" : "bg-default-50",
      member?.offline || branch?.offline
        ? "border-danger/40"
        : "border-default-300",
      member?.paused || branch?.dashed || kind === "external"
        ? "border-dashed"
        : "",
      selected ? "ring-2 ring-primary" : "",
      !selected && isDownstreamRelated ? "ring-1 ring-primary/50" : "",
      !selected && isUpstreamRelated ? "ring-1 ring-warning/60" : "",
      orientation === "horizontal" ? "w-40 shrink-0" : "w-full max-w-full",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div
        key={`${node.entryId ?? node.address}-${index}`}
        className={nodeClass}
        data-entry-id={node.entryId}
        data-flow-index={index}
        data-testid="network-path-node"
      >
        <button
          aria-expanded={selected}
          aria-label={`追踪路径 ${node.nodeName} ${node.address}`}
          className="flex min-w-0 max-w-full flex-wrap items-center gap-1 text-left"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (node.traceEntryId) toggleEntry(node.traceEntryId);
          }}
        >
          <span className="min-w-0 break-words text-xs font-medium">
            {node.nodeName}
          </span>
          <GeoFlag code={node.countryCode} source={node.countrySource} />
          {member?.offline || branch?.offline ? (
            <Chip color="danger" size="sm" variant="flat">
              {tr("离线")}
            </Chip>
          ) : null}
          {member?.paused || branch?.status === "paused" ? (
            <Chip color="warning" size="sm" variant="flat">
              {tr("暂停")}
            </Chip>
          ) : null}
          {branch && targetTypeLabel(branch.targetManaged)}
          {branch && targetIxEntryLabel(branch.ixEntry)}
          {node.entryId && (sharedCountByEntry.get(node.entryId) ?? 0) > 1 && (
            <Chip color="primary" size="sm" variant="flat">
              {tr("共享规则")}
            </Chip>
          )}
        </button>
        <button
          aria-label={`${tr("复制地址")} ${node.address}`}
          className="mt-1 block w-full break-all text-left font-mono text-[0.7rem] tabular-nums text-muted-data hover:text-foreground"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            copyAddress(node.address);
          }}
        >
          {node.address || "—"}
        </button>
        {node.terminalLabel && (
          <div className="mt-1">
            <Chip
              color={node.terminalLabel === "已知终点" ? "default" : "warning"}
              size="sm"
              variant="flat"
            >
              {tr(node.terminalLabel)}
            </Chip>
          </div>
        )}
      </div>
    );
  };

  const renderFlowItem = (
    item: PathFlowItem,
    index: number,
    orientation: "horizontal" | "vertical",
  ) => {
    const vertical = orientation === "vertical";

    if (item.kind === "node") {
      return renderFlowNode(item.node, index, orientation);
    }

    if (item.kind === "segment") {
      const udpOnly =
        !item.branch.segment.tcpSupported &&
        item.branch.segment.protocols.length === 1 &&
        item.branch.segment.protocols[0] === "udp";
      const lineColorClass = item.branch.dashed
        ? "text-warning"
        : item.branch.tone === "ok"
          ? "text-success"
          : item.branch.tone === "danger"
            ? "text-danger"
            : item.branch.tone === "warning"
              ? "text-warning"
              : "text-muted-data";
      const linePatternClass = item.branch.dashed ? "border-dashed" : "";

      return (
        <div
          key={`${item.branch.segment.id}-${index}`}
          className={
            vertical
              ? "flex w-full min-w-0 flex-col items-stretch justify-center gap-1.5"
              : "flex min-w-[7rem] flex-1 flex-col justify-center gap-1.5"
          }
          data-forward-id={item.member.forwardId}
          data-segment-id={item.branch.segment.id}
          data-testid="network-path-segment"
        >
          <div className="flex min-w-0 items-center justify-center gap-1">
            <button
              aria-label={`打开规则 ${item.member.forwardName}`}
              className="min-w-0 truncate text-center text-xs font-medium hover:underline"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onOpenSheet(item.member.forwardId);
              }}
            >
              {item.member.forwardName}
            </button>
            {udpOnly && (
              <Chip color="warning" size="sm" variant="flat">
                {tr("仅 UDP")}
              </Chip>
            )}
          </div>
          {vertical ? (
            <div
              className={`relative flex h-14 min-w-0 flex-col items-center justify-center ${lineColorClass}`}
            >
              <span
                aria-hidden="true"
                className={`absolute bottom-0 left-1/2 top-0 -translate-x-1/2 border-l border-current ${linePatternClass}`}
              />
              <span className="relative z-10 max-w-full bg-content1 px-1">
                <SegmentLatencyControl
                  compact
                  item={buildSegmentLatencyItem(snapshot, item.branch.segment)}
                />
              </span>
              <svg
                aria-hidden="true"
                className="absolute bottom-0 left-1/2 h-2 w-2 -translate-x-1/2"
                fill="none"
                viewBox="0 0 8 8"
              >
                <path
                  d="M1 1 4 7 7 1"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.2"
                />
              </svg>
            </div>
          ) : (
            <div
              className={`relative flex h-6 min-w-0 items-center justify-center ${lineColorClass}`}
            >
              <span
                aria-hidden="true"
                className={`absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-current ${linePatternClass}`}
              />
              <span className="relative z-10 max-w-full bg-content1 px-1">
                <SegmentLatencyControl
                  compact
                  item={buildSegmentLatencyItem(snapshot, item.branch.segment)}
                />
              </span>
              <svg
                aria-hidden="true"
                className="absolute right-0 top-1/2 h-2 w-2 -translate-y-1/2"
                fill="none"
                viewBox="0 0 8 8"
              >
                <path
                  d="M1 1 7 4 1 7"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.2"
                />
              </svg>
            </div>
          )}
        </div>
      );
    }

    const marker = manualMarker(item.upstream, item.downstream, item.branch);
    const downstreamInfo = entryInfoById.get(item.downstream.entryId);
    const upstreamAddress =
      item.branch.upstreamTarget ||
      item.branch.targetAddress ||
      item.branch.targetLabel;
    const downstreamAddress =
      downstreamInfo?.address ||
      formatHostPort(item.downstream.entry.ip, item.downstream.entry.port);

    return (
      <div
        key={`manual-${item.branch.segment.id}-${index}`}
        className={
          vertical
            ? "flex w-full min-w-0 justify-center"
            : "flex w-36 min-w-0 shrink-0 items-center"
        }
      >
        <ManualLinkIndicator
          compact
          downstreamAddress={downstreamAddress}
          marker={marker}
          orientation={orientation}
          upstreamAddress={upstreamAddress}
          onUnmark={onUnmarkPortLink}
        />
      </div>
    );
  };

  const renderMergeSource = (
    source: MergedPathSource,
    shared: PathRuleEntry,
    index: number,
  ) => {
    const { member, branch, entryNode } = source;
    const latencyItem = buildSegmentLatencyItem(snapshot, branch.segment);
    const targetAddress = branch.targetAddress || branch.targetLabel;
    const sharedInfo = entryInfoById.get(shared.entryId);
    const upstreamAddress = branch.upstreamTarget || targetAddress;
    const downstreamAddress =
      sharedInfo?.address || formatHostPort(shared.entry.ip, shared.entry.port);
    const marker = branch.manual
      ? manualMarker(member, shared, branch)
      : undefined;
    const udpOnly =
      !member.branches.some((item) => item.segment.tcpSupported) &&
      member.branches.some(
        (item) =>
          item.segment.protocols.length === 1 &&
          item.segment.protocols[0] === "udp",
      );

    return (
      <div
        key={member.entryId}
        className="flex min-w-0 flex-col gap-1.5"
        data-testid="network-merge-source"
      >
        {renderFlowNode(entryNode, index, "vertical")}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 px-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <button
              aria-label={`打开规则 ${member.forwardName}`}
              className="min-w-0 truncate text-left text-xs font-medium hover:underline"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onOpenSheet(member.forwardId);
              }}
            >
              {member.forwardName}
            </button>
            {udpOnly && (
              <Chip color="warning" size="sm" variant="flat">
                {tr("仅 UDP")}
              </Chip>
            )}
          </div>
          <SegmentLatencyControl compact item={latencyItem} />
        </div>
        {branch.manual && (
          <>
            {targetAddress && (
              <button
                aria-label={`复制地址 ${targetAddress}`}
                className="block max-w-full break-all px-0.5 text-left font-mono text-[0.65rem] text-muted-data hover:text-foreground"
                data-testid="network-merge-source-target"
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  copyAddress(targetAddress);
                }}
              >
                → {targetAddress}
              </button>
            )}
            <ManualLinkIndicator
              compact
              inline
              downstreamAddress={downstreamAddress}
              marker={marker}
              upstreamAddress={upstreamAddress}
              onUnmark={onUnmarkPortLink}
            />
          </>
        )}
      </div>
    );
  };

  const renderMergedPath = (
    layout: MergedPathLayout,
    orientation: "horizontal" | "vertical",
  ) => {
    const horizontal = orientation === "horizontal";
    const visibleSources = layout.sources.slice(0, MAX_MERGED_SOURCES);
    const hiddenSourceCount = layout.sources.length - visibleSources.length;
    const displayRowCount =
      visibleSources.length + (hiddenSourceCount > 0 ? 1 : 0);
    const allManual = layout.sources.every((source) => source.branch.manual);
    const flowItems: PathFlowItem[] = [
      ...layout.sources.map((source) => ({
        kind: "node" as const,
        node: source.entryNode,
      })),
      ...layout.tailItems,
    ];
    const tail = layout.tailItems.map((item, index) =>
      renderFlowItem(item, index, orientation),
    );
    const renderMergeOverflow = (className = "") => (
      <div
        className={`flex min-w-0 items-center justify-center rounded-lg border border-dashed border-default-300 bg-default-50 px-2.5 py-2 text-xs text-muted-data ${className}`}
        data-testid="network-merge-overflow"
      >
        <span className="font-medium tabular-nums">
          {tr("+{count} 个入口", { count: hiddenSourceCount })}
        </span>
      </div>
    );
    const rowPadding = (index: number) =>
      index === 0
        ? "pb-1.5"
        : index === displayRowCount - 1
          ? "pt-1.5"
          : "py-1.5";

    if (!horizontal) {
      const compactBracket = displayRowCount === 2;

      return (
        <div className="space-y-2" data-testid="network-merged-path">
          <div className="grid grid-cols-2 items-stretch gap-2">
            {visibleSources.map((source, index) =>
              renderMergeSource(source, layout.shared, index),
            )}
            {hiddenSourceCount > 0 && renderMergeOverflow("col-span-2")}
          </div>
          {compactBracket ? (
            <div
              aria-hidden="true"
              className="relative mx-auto h-9 w-1/2 text-muted-data/60"
            >
              <span
                className={`absolute inset-x-0 top-0 h-1/2 rounded-b-lg border-x border-b border-current ${allManual ? "border-dashed" : ""}`}
              />
              <span
                className={`absolute left-1/2 top-1/2 h-1/2 -translate-x-1/2 border-l border-current ${allManual ? "border-dashed" : ""}`}
              />
              <svg
                className="absolute bottom-0 left-1/2 h-2 w-2 -translate-x-1/2"
                fill="none"
                viewBox="0 0 8 8"
              >
                <path
                  d="M1 1 4 7 7 1"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.2"
                />
              </svg>
            </div>
          ) : (
            <div
              aria-hidden="true"
              className="relative mx-auto h-9 w-full text-muted-data/60"
            >
              <span
                className={`absolute inset-x-0 top-0 border-t border-current ${allManual ? "border-dashed" : ""}`}
              />
              <span
                className={`absolute bottom-0 left-1/2 top-0 -translate-x-1/2 border-l border-current ${allManual ? "border-dashed" : ""}`}
              />
              <svg
                className="absolute bottom-0 left-1/2 h-2 w-2 -translate-x-1/2"
                fill="none"
                viewBox="0 0 8 8"
              >
                <path
                  d="M1 1 4 7 7 1"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.2"
                />
              </svg>
            </div>
          )}
          <div className="flex min-w-0 flex-col items-stretch gap-2">
            {tail}
          </div>
          {renderFlowImpactPanel(flowItems)}
        </div>
      );
    }

    return (
      <div className="space-y-2" data-testid="network-merged-path">
        <div
          className="grid items-stretch"
          style={{
            gridTemplateColumns: "minmax(14rem, 17rem) 2rem minmax(0,1fr)",
            gridTemplateRows: `repeat(${displayRowCount}, auto)`,
          }}
        >
          {visibleSources.map((source, index) => (
            <Fragment key={source.member.entryId}>
              <div
                className={rowPadding(index)}
                style={{ gridColumn: 1, gridRow: index + 1 }}
              >
                {renderMergeSource(source, layout.shared, index)}
              </div>
              <div
                className="relative flex items-center text-muted-data/60"
                style={{ gridColumn: 2, gridRow: index + 1 }}
              >
                <span
                  className={`w-full border-t border-current ${source.branch.manual ? "border-dashed" : ""}`}
                />
                <span
                  className={`absolute left-1/2 -translate-x-1/2 border-l border-current ${source.branch.manual ? "border-dashed" : ""}`}
                  style={{
                    top: index === 0 ? "50%" : 0,
                    bottom: index === displayRowCount - 1 ? "50%" : 0,
                  }}
                />
              </div>
            </Fragment>
          ))}
          {hiddenSourceCount > 0 && (
            <Fragment key="merge-overflow">
              <div
                className={rowPadding(visibleSources.length)}
                style={{ gridColumn: 1, gridRow: displayRowCount }}
              >
                {renderMergeOverflow()}
              </div>
              <div
                className="relative flex items-center text-muted-data/60"
                style={{ gridColumn: 2, gridRow: displayRowCount }}
              >
                <span className="w-full border-t border-dashed border-current" />
                <span
                  className={`absolute left-1/2 -translate-x-1/2 border-l border-current ${allManual ? "border-dashed" : ""}`}
                  style={{ top: 0, bottom: "50%" }}
                />
              </div>
            </Fragment>
          )}
          <div
            className="relative flex min-w-0 items-center gap-2 pl-4"
            style={{
              gridColumn: 3,
              gridRow: `1 / span ${displayRowCount}`,
            }}
          >
            <span
              aria-hidden="true"
              className={`absolute right-full top-1/2 w-4 border-t border-current text-muted-data/60 ${allManual ? "border-dashed" : ""}`}
            />
            <svg
              aria-hidden="true"
              className="absolute right-full top-1/2 h-2 w-2 translate-x-full -translate-y-1/2 text-muted-data/60"
              fill="none"
              viewBox="0 0 8 8"
            >
              <path
                d="M1 1 7 4 1 7"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.2"
              />
            </svg>
            {tail}
          </div>
        </div>
        {renderFlowImpactPanel(flowItems)}
      </div>
    );
  };

  const renderFlowImpactPanel = (items: PathFlowItem[]) => {
    if (
      !selection ||
      !items.some(
        (item) =>
          item.kind === "node" && item.node.traceEntryId === selection.entryId,
      )
    ) {
      return null;
    }

    return (
      <div
        className="mt-2 space-y-1.5 rounded-lg bg-default-50 p-2 text-xs text-default-700"
        data-testid="network-impact-panel"
      >
        <div>
          <span className="font-medium">{tr("影响范围")}：</span>
          {selection.upstreamEntries.length === 0 ? (
            <span className="text-muted-data">{tr("无可见上游")}</span>
          ) : (
            <span className="text-muted-data">
              {tr("{count} 条上游入口", {
                count: selection.upstreamEntries.length,
              })}
            </span>
          )}
        </div>
        {selection.upstreamEntries.length > 0 && (
          <ul className="space-y-0.5 pl-2">
            {selection.upstreamEntries.map((item) => (
              <li key={item.entryId} className="truncate">
                {item.nodeName} · {item.address} · {item.forwardName}
              </li>
            ))}
          </ul>
        )}
        <div>
          <span className="font-medium">{tr("后续去向")}：</span>
          {selection.downstreamEntries.length === 0 ? (
            <span className="text-muted-data">
              {tr("当前入口之后没有更多规则")}
            </span>
          ) : (
            <span className="text-muted-data">
              {tr("{count} 条下游入口", {
                count: selection.downstreamEntries.length,
              })}
            </span>
          )}
        </div>
        {selection.downstreamEntries.length > 0 && (
          <ul className="space-y-0.5 pl-2">
            {selection.downstreamEntries.map((item) => (
              <li key={item.entryId} className="truncate">
                {item.nodeName} · {item.address} · {item.forwardName}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const renderGroupMember = (group: PathNodeGroup, member: PathRuleEntry) => {
    if (filterForwardIds && !filterForwardIds.has(member.forwardId)) {
      return renderContextRule(member);
    }

    return renderRule(member, { inCycle: group.kind === "cycle" });
  };

  const renderGroup = (group: PathNodeGroup) => {
    if (group.kind === "cycle") {
      return (
        <div
          key={group.key}
          className="space-y-2 rounded-xl border border-dashed border-warning/60 bg-warning/5 p-2"
          data-cycle="true"
          data-testid="network-cycle-group"
        >
          <div className="flex items-center gap-1.5 text-xs text-warning">
            <Chip color="warning" size="sm" variant="flat">
              {tr("循环")}
            </Chip>
            <span>
              {tr("检测到循环，保留 {count} 条规则", {
                count: group.members.length,
              })}
            </span>
          </div>
          {group.members.map((member) => renderGroupMember(group, member))}
        </div>
      );
    }

    return group.members.map((member) => renderGroupMember(group, member));
  };

  if (model.components.length === 0) {
    return (
      <div
        className="rounded-xl bg-content1 p-6 text-center text-sm text-muted-data shadow-panel"
        data-testid="network-path-view"
      >
        {tr("暂无可展示的路径")}
      </div>
    );
  }

  return (
    <div
      ref={pathViewRef}
      className="space-y-5"
      data-testid="network-path-view"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-content1 px-4 py-3 text-[0.8125rem] shadow-panel">
        <div className="flex flex-wrap items-center gap-2">
          <Chip
            color={snapshot.scope === "visible" ? "warning" : "primary"}
            size="sm"
            variant="flat"
          >
            {snapshot.scope === "visible" ? tr("可见路径") : tr("完整路径")}
          </Chip>
          <span className="text-muted-data">
            {tr("{rules} 条规则 · {entries} 个入口", {
              rules: visibleRuleCount,
              entries: entryCount,
            })}
          </span>
          {hasFilter && (
            <Chip color="default" size="sm" variant="flat">
              {tr("保留路径上下文")}
            </Chip>
          )}
          {model.components.some((component) => component.hasCycle) && (
            <Chip color="warning" size="sm" variant="flat">
              {tr("存在循环")}
            </Chip>
          )}
        </div>
        <div className="text-xs text-muted-data">
          {snapshot.scope === "visible"
            ? tr("仅展示当前账号有权查看的规则与地址")
            : tr("点击入口可追踪后续，点击共享规则可查看影响范围")}
        </div>
      </div>

      {hiddenRuleCount > 0 && (
        <div
          className="rounded-xl border border-warning/40 bg-warning/5 px-4 py-2.5 text-xs text-warning"
          data-testid="network-render-limit-notice"
        >
          {tr(
            "共 {total} 条规则，当前仅渲染前 {count} 条入口。请使用搜索或筛选缩小范围。",
            {
              total: model.totalRules,
              count: MAX_RENDERED_SEGMENTS,
            },
          )}
        </div>
      )}

      {renderedModel.components.map((component, chainIndex) => {
        const linearPath = buildLinearPath(component, snapshot.scope);
        const mergedPath = buildMergedPath(component, snapshot.scope);
        const hasFilteredContext = Boolean(
          filterForwardIds &&
            (linearPath?.items.some(
              (item) =>
                item.kind === "segment" &&
                !filterForwardIds.has(item.member.forwardId),
            ) ||
              (mergedPath &&
                (mergedPath.sources.some(
                  (source) => !filterForwardIds.has(source.member.forwardId),
                ) ||
                  mergedPath.tailItems.some(
                    (item) =>
                      item.kind === "segment" &&
                      !filterForwardIds.has(item.member.forwardId),
                  )))),
        );
        const showLinearPath = Boolean(linearPath && !hasFilteredContext);
        const showMergedPath = Boolean(mergedPath && !hasFilteredContext);
        const wideLinearPath = Boolean(
          linearPath && canRenderLinearPathWide(linearPath, containerWidth),
        );
        const wideMergedPath = Boolean(
          mergedPath && canRenderMergedPathWide(mergedPath, containerWidth),
        );

        const chainRuleCount = new Set(
          component.levels.flatMap((level) =>
            level.groups.flatMap((group) =>
              group.members.map((member) => member.forwardId),
            ),
          ),
        ).size;

        return (
          <section
            key={component.id}
            aria-label={tr("链路 {index}", { index: chainIndex + 1 })}
            className="overflow-hidden rounded-2xl border border-default-200/80 bg-content1 shadow-panel"
            data-chain-index={chainIndex}
            data-has-cycle={component.hasCycle ? "true" : "false"}
            data-testid="network-path-component"
          >
            <header className="flex items-center justify-between gap-2 border-b border-divider bg-default-50/80 px-3 py-2">
              <span className="inline-flex items-center rounded-md bg-content1 px-2 py-0.5 text-[0.7rem] font-medium text-foreground ring-1 ring-inset ring-default-200">
                {tr("链路 {index}", { index: chainIndex + 1 })}
              </span>
              <span className="shrink-0 text-[0.7rem] tabular-nums text-muted-data">
                {tr("{count} 条规则", { count: chainRuleCount })}
              </span>
            </header>
            <div className="p-3" data-testid="network-path-body">
              {showMergedPath && mergedPath ? (
                renderMergedPath(
                  mergedPath,
                  wideMergedPath ? "horizontal" : "vertical",
                )
              ) : showLinearPath && linearPath ? (
                <div className="space-y-2" data-testid="network-linear-path">
                  <div
                    className={
                      wideLinearPath
                        ? "flex flex-row items-center gap-2"
                        : "flex min-w-0 flex-col items-stretch gap-2"
                    }
                    data-layout={wideLinearPath ? "horizontal" : "vertical"}
                    data-testid="network-linear-path-items"
                  >
                    {linearPath.items.map((item, index) =>
                      renderFlowItem(
                        item,
                        index,
                        wideLinearPath ? "horizontal" : "vertical",
                      ),
                    )}
                  </div>
                  {renderFlowImpactPanel(linearPath.items)}
                </div>
              ) : (
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:overflow-x-auto md:pb-1">
                  {component.levels.map((level, levelIndex) => {
                    const stage = level.groups[0].stage;
                    const mixed = level.groups.some(
                      (group) => group.stage !== stage,
                    );

                    return (
                      <div
                        key={`${component.id}-level-${level.index}`}
                        className="flex min-w-0 flex-1 flex-col gap-2 md:min-w-[15rem]"
                      >
                        {(!mixed || levelIndex > 0) && (
                          <div className="flex items-center gap-1.5 text-[0.7rem] text-muted-data">
                            {levelIndex > 0 && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="hidden md:inline"
                                >
                                  →
                                </span>
                                <span aria-hidden="true" className="md:hidden">
                                  ↓
                                </span>
                              </>
                            )}
                            {!mixed && (
                              <span data-testid="network-path-stage">
                                {stageLabels[stage]}
                              </span>
                            )}
                          </div>
                        )}
                        <div className="space-y-2">
                          {level.groups.map((group) =>
                            mixed ? (
                              <div key={group.key} className="space-y-1">
                                <div
                                  className="text-[0.7rem] text-muted-data"
                                  data-testid="network-path-stage"
                                >
                                  {stageLabels[group.stage]}
                                </div>
                                {renderGroup(group)}
                              </div>
                            ) : (
                              renderGroup(group)
                            ),
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
