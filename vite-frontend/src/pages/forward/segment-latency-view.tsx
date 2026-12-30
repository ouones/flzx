import type { Forward } from "@/pages/forward/types";
import type {
  ForwardLatencyRow,
  SegmentLatencyItem,
} from "@/pages/forward/segment-latency";
import type { SegmentDisplay } from "@/pages/forward/path-view";

import { useMemo } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";
import { useNetworkLatency } from "@/pages/forward/network-latency-context";
import { InlineAddress } from "@/pages/forward/address-flags";
import { formatInAddress, formatRemoteAddress } from "@/pages/forward/address";
import {
  buildForwardLatencyRows,
  buildSegmentLatencyItems,
  segmentLatencyTargetAddress,
} from "@/pages/forward/segment-latency";
import { copyWithToast } from "@/utils/clipboard";

function SegmentGeoFlag({ code, source }: { code?: string; source?: string }) {
  const { t: tr } = useI18n();

  if (code) return <CountryFlag code={code} />;
  if (source === "private" || source === "unknown") {
    return (
      <span className="text-[0.65rem] text-muted-data">
        {source === "private" ? tr("内网") : tr("未知地区")}
      </span>
    );
  }

  return null;
}

function latencyBadgeClass(display: SegmentDisplay): string {
  if (display.dashed) {
    return "border border-dashed border-warning/70 text-warning";
  }

  switch (display.tone) {
    case "ok":
      return "bg-success/10 text-success";
    case "danger":
      return "bg-danger/10 text-danger";
    case "warning":
      return "bg-warning/10 text-warning";
    default:
      return "bg-default-100 text-muted-data";
  }
}

function latencyToneText(display: SegmentDisplay): string {
  switch (display.tone) {
    case "ok":
      return "text-success";
    case "danger":
      return "text-danger";
    case "warning":
      return "text-warning";
    default:
      return "text-muted-data";
  }
}

export function SegmentLatencyControl({
  item,
  compact = false,
  plain = false,
  className = "",
}: {
  item: SegmentLatencyItem;
  compact?: boolean;
  plain?: boolean;
  className?: string;
}) {
  const { t: tr } = useI18n();
  const latency = useNetworkLatency();
  const { segment, display, result } = item;
  const refreshing = latency?.refreshingIds.has(segment.id) ?? false;
  const error = latency?.refreshErrors[segment.id];
  const labelVars = {
    entry: item.entryLabel,
    target: item.targetLabel,
  };
  const refreshLabel = tr("刷新延迟 {entry} → {target}", labelVars);
  const currentStatus = result?.message
    ? `${display.label}，${result.message}`
    : display.label;
  const buttonLabel = tr("{action}，当前状态 {status}", {
    action: refreshing
      ? tr("正在刷新延迟 {entry} → {target}", labelVars)
      : refreshLabel,
    status: currentStatus,
  });

  return (
    <span
      className={`inline-flex min-w-0 items-center gap-1 ${className}`}
      data-forward-id={segment.forwardId}
      data-segment-id={segment.id}
      data-testid="segment-latency"
    >
      {latency && (
        <button
          aria-busy={refreshing}
          aria-label={buttonLabel}
          className={
            plain
              ? `inline-flex min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center gap-1 px-1.5 py-0.5 text-[0.7rem] tabular-nums transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-wait disabled:opacity-60 ${latencyToneText(display)}`
              : `inline-flex min-h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[0.7rem] tabular-nums transition-colors hover:brightness-95 active:brightness-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-wait disabled:opacity-60 ${latencyBadgeClass(display)} ${
                  compact ? "px-1" : ""
                }`
          }
          data-forward-id={segment.forwardId}
          data-segment-id={segment.id}
          data-testid="segment-latency-refresh"
          disabled={refreshing}
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            void latency.refreshSegment(segment.forwardId, segment.id);
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span
            className="shrink-0"
            data-status={display.status}
            data-testid="segment-latency-status"
          >
            {display.label}
          </span>
          {refreshing && (
            <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
          )}
        </button>
      )}
      {!latency && (
        <span
          className={
            plain
              ? `shrink-0 px-1.5 py-0.5 text-[0.7rem] tabular-nums ${latencyToneText(display)}`
              : `shrink-0 rounded-md px-1.5 py-0.5 text-[0.7rem] tabular-nums ${latencyBadgeClass(display)}`
          }
          data-status={display.status}
          data-testid="segment-latency-status"
        >
          {display.label}
        </span>
      )}
      {error && (
        <span
          aria-live="polite"
          className="max-w-[10rem] break-words text-[0.7rem] text-danger"
          role="status"
        >
          {error}
        </span>
      )}
    </span>
  );
}

/** Per-segment latency list for one rule in the detail sheet. */
export function ForwardLatencyDetails({ forwardId }: { forwardId: number }) {
  const { t: tr } = useI18n();
  const latency = useNetworkLatency();
  const snapshot = latency?.snapshot ?? null;
  const items = useMemo(
    () => (snapshot ? buildSegmentLatencyItems(snapshot, forwardId) : []),
    [forwardId, snapshot],
  );

  if (!snapshot) return null;

  return (
    <div
      className="space-y-1.5 rounded-lg bg-default-50 p-2 text-xs"
      data-forward-id={forwardId}
      data-testid="forward-latency-details"
    >
      <div className="font-medium text-muted-data">{tr("分段延迟")}</div>
      {items.length === 0 ? (
        <div className="text-muted-data" data-testid="forward-latency-empty">
          —
        </div>
      ) : (
        items.map((item) => (
          <div
            key={item.segment.id}
            className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-divider bg-content1 px-2 py-1.5"
            data-forward-id={forwardId}
            data-segment-id={item.segment.id}
            data-testid="forward-latency-segment"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <SegmentGeoFlag
                  code={item.segment.entry.countryCode}
                  source={item.segment.entry.countrySource}
                />
                <span className="font-medium text-foreground">
                  {item.segment.entry.nodeName}
                </span>
                <CopyableForwardLatencyAddress
                  mode="in"
                  port={null}
                  value={item.entryAddress}
                />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-muted-data">
                <span aria-hidden="true">→</span>
                <SegmentGeoFlag
                  code={item.segment.target.countryCode}
                  source={item.segment.target.countrySource}
                />
                <CopyableForwardLatencyAddress
                  mode="remote"
                  port={null}
                  value={segmentLatencyTargetAddress(item)}
                />
              </div>
            </div>
            <SegmentLatencyControl compact item={item} />
          </div>
        ))
      )}
    </div>
  );
}

function ResolvedLatencyDetails({ row }: { row: ForwardLatencyRow }) {
  const { t: tr } = useI18n();
  const addressCount = new Set(row.items.map((item) => item.targetAddress))
    .size;
  const attentionCount = row.items.filter(
    (item) => item.display.status !== "ok",
  ).length;

  return (
    <div role="presentation" onClick={(event) => event.stopPropagation()}>
      <details className="min-w-0">
        <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md px-1 py-0.5 text-[0.7rem] text-default-600 hover:bg-default-100">
          <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0" />
          {addressCount > 1
            ? tr("解析地址 {count} 个", { count: addressCount })
            : tr("分段结果 {count} 条", { count: row.items.length })}
          {attentionCount > 0 && (
            <span className="ml-1 text-warning">
              {tr("{count} 项需关注", { count: attentionCount })}
            </span>
          )}
        </summary>
        <div className="mt-1 space-y-1 rounded-md border border-divider bg-content1 p-1.5">
          {row.items.map((item) => (
            <div
              key={item.segment.id}
              className="flex min-w-0 flex-wrap items-center justify-between gap-1"
            >
              <SegmentGeoFlag
                code={item.segment.target.countryCode}
                source={item.segment.target.countrySource}
              />
              <CopyableForwardLatencyAddress
                mode="remote"
                port={null}
                value={segmentLatencyTargetAddress(item)}
              />
              <SegmentLatencyControl compact item={item} />
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

function CopyableForwardLatencyAddress({
  value,
  port,
  mode,
  locations,
}: {
  value: string;
  port: number | null;
  mode: "in" | "remote";
  locations?: Forward["addressGeo"];
}) {
  const { t: tr } = useI18n();
  const copyText =
    mode === "in"
      ? formatInAddress(value, port ?? 0)
      : formatRemoteAddress(value);

  if (!copyText) {
    return (
      <InlineAddress
        locations={locations}
        mode={mode}
        port={port}
        value={value}
      />
    );
  }

  const label = tr("复制地址 {address}", { address: copyText });

  return (
    <button
      aria-label={label}
      className="inline-flex min-w-0 max-w-full cursor-copy rounded-sm text-left font-[inherit] text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
      title={label}
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        void copyWithToast(copyText, tr("已复制地址"));
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <InlineAddress
        locations={locations}
        mode={mode}
        port={port}
        value={value}
      />
    </button>
  );
}

function ForwardLatencyArrow({ item }: { item?: SegmentLatencyItem }) {
  const dashed = item?.display.dashed ?? false;
  const lineClass = `h-0 min-w-3 flex-1 border-t border-current ${
    dashed ? "border-dashed" : ""
  }`;

  return (
    <span
      className="inline-flex min-w-[5rem] flex-1 items-center text-default-400"
      data-testid="forward-latency-arrow"
    >
      <span aria-hidden="true" className={lineClass} />
      {item && <SegmentLatencyControl plain item={item} />}
      <span aria-hidden="true" className={lineClass} />
      <svg
        aria-hidden="true"
        className="h-2 w-2 shrink-0"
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
    </span>
  );
}

function ForwardLatencyEndpointContent({
  forward,
  row,
  inlineLatency = false,
}: {
  forward: Forward;
  row: ForwardLatencyRow;
  inlineLatency?: boolean;
}) {
  const { t: tr } = useI18n();
  const detailTag = row.kind === "detail" && (
    <span className="shrink-0 rounded bg-warning/10 px-1 font-sans text-[0.7rem] text-warning">
      {tr("分段明细")}
    </span>
  );
  const entry = (
    <CopyableForwardLatencyAddress
      locations={forward.addressGeo}
      mode="in"
      port={null}
      value={row.entryAddress}
    />
  );
  const target = (
    <CopyableForwardLatencyAddress
      locations={forward.addressGeo}
      mode="remote"
      port={null}
      value={row.targetAddress}
    />
  );

  return (
    <>
      {detailTag}
      {entry}
      {inlineLatency ? (
        <ForwardLatencyArrow
          item={row.items.length === 1 ? row.items[0] : undefined}
        />
      ) : (
        <span aria-hidden="true">→</span>
      )}
      {target}
    </>
  );
}

function ForwardLatencyEndpointRows({
  forward,
  rows,
}: {
  forward: Forward;
  rows: ForwardLatencyRow[];
}) {
  if (rows.length === 0) {
    return (
      <div className="min-w-0 font-mono text-muted-data [overflow-wrap:anywhere]">
        <CopyableForwardLatencyAddress
          locations={forward.addressGeo}
          mode="in"
          port={forward.inPort}
          value={forward.inIp}
        />{" "}
        →{" "}
        <CopyableForwardLatencyAddress
          locations={forward.addressGeo}
          mode="remote"
          port={null}
          value={forward.remoteAddr}
        />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-1 font-mono text-muted-data [overflow-wrap:anywhere]">
      {rows.map((row) => (
        <div
          key={row.key}
          className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5"
          data-testid="forward-latency-endpoint"
        >
          <ForwardLatencyEndpointContent forward={forward} row={row} />
        </div>
      ))}
    </div>
  );
}

function ForwardLatencyResults({
  forwardId,
  rows,
}: {
  forwardId: number;
  rows: ForwardLatencyRow[];
}) {
  const { t: tr } = useI18n();

  return (
    <div
      className="space-y-1 text-xs"
      data-forward-id={forwardId}
      data-testid="forward-latency-summary"
    >
      {rows.map((row) => (
        <div
          key={row.key}
          className={
            row.items.length > 0
              ? "flex min-h-6 min-w-0 flex-wrap items-center gap-1"
              : "min-h-6"
          }
          data-forward-id={forwardId}
          data-segment-id={
            row.items.length === 1 ? row.items[0].segment.id : undefined
          }
          data-testid="forward-latency-segment"
        >
          {row.items.length > 1 && <ResolvedLatencyDetails row={row} />}
          {row.items.length === 1 && (
            <>
              {row.kind === "detail" && (
                <span className="shrink-0 rounded bg-warning/10 px-1 text-[0.7rem] text-warning">
                  {tr("分段明细")}
                </span>
              )}
              <SegmentLatencyControl compact item={row.items[0]} />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** Compact endpoint and segment latency rows for grouped rule lists. */
export function ForwardLatencySummary({ forward }: { forward: Forward }) {
  const latency = useNetworkLatency();
  const rows = useMemo(
    () => buildForwardLatencyRows(forward, latency?.snapshot ?? null),
    [forward, latency?.snapshot],
  );

  if (rows.length === 0) {
    return <ForwardLatencyEndpointRows forward={forward} rows={rows} />;
  }

  return (
    <div
      className="mt-1 flex min-w-0 flex-col items-center gap-1"
      data-forward-id={forward.id}
      data-testid="forward-latency-summary"
    >
      {rows.map((row) => (
        <div
          key={row.key}
          className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-1 rounded-md bg-default-50 px-1.5 py-0.5 text-[0.7rem] text-muted-data"
          data-forward-id={forward.id}
          data-segment-id={
            row.items.length === 1 ? row.items[0].segment.id : undefined
          }
          data-testid="forward-latency-segment"
        >
          <ForwardLatencyEndpointContent
            inlineLatency
            forward={forward}
            row={row}
          />
          {row.items.length > 1 && <ResolvedLatencyDetails row={row} />}
        </div>
      ))}
    </div>
  );
}

/** Address and result cells render one latency group in the same table row. */
export function ForwardLatencyTableCells({
  forward,
  row,
}: {
  forward: Forward;
  row?: ForwardLatencyRow;
}) {
  const rows = row ? [row] : [];

  return (
    <>
      <td className="max-w-[18rem] px-3 py-2.5 font-mono text-muted-data [overflow-wrap:anywhere]">
        <ForwardLatencyEndpointRows forward={forward} rows={rows} />
      </td>
      <td className="px-3 py-2.5 align-top">
        <ForwardLatencyResults forwardId={forward.id} rows={rows} />
      </td>
    </>
  );
}
