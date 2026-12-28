import type { SegmentLatencyItem } from "@/pages/forward/segment-latency";
import type { SegmentDisplay } from "@/pages/forward/path-view";

import { useMemo } from "react";
import { RefreshCw } from "lucide-react";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";
import { useNetworkLatency } from "@/pages/forward/network-latency-context";
import { buildSegmentLatencyItems } from "@/pages/forward/segment-latency";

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

export function SegmentLatencyControl({
  item,
  compact = false,
  className = "",
}: {
  item: SegmentLatencyItem;
  compact?: boolean;
  className?: string;
}) {
  const { t: tr } = useI18n();
  const latency = useNetworkLatency();
  const { segment, display, result } = item;
  const refreshing = latency?.refreshingIds.has(segment.id) ?? false;
  const error = latency?.refreshErrors[segment.id];
  const targetForLabel =
    item.isDomain && item.targetAddress !== item.targetLabel
      ? `${item.targetLabel} (${item.targetAddress})`
      : item.targetLabel;
  const refreshLabel = tr("刷新延迟 {entry} → {target}", {
    entry: item.entryLabel,
    target: targetForLabel,
  });
  const statusTitle = result?.message || display.label;

  return (
    <span
      className={`inline-flex min-w-0 items-center gap-1 ${className}`}
      data-forward-id={segment.forwardId}
      data-segment-id={segment.id}
      data-testid="segment-latency"
    >
      <span
        className={`shrink-0 rounded-md px-1.5 py-0.5 text-[0.7rem] tabular-nums ${latencyBadgeClass(display)}`}
        data-status={display.status}
        data-testid="segment-latency-status"
        title={statusTitle}
      >
        {display.label}
      </span>
      {latency && (
        <button
          aria-busy={refreshing}
          aria-label={refreshLabel}
          className={`inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[0.7rem] text-default-600 transition-colors hover:bg-default-100 hover:text-foreground disabled:cursor-wait disabled:opacity-60 ${
            compact ? "px-1" : ""
          }`}
          data-forward-id={segment.forwardId}
          data-segment-id={segment.id}
          data-testid="segment-latency-refresh"
          disabled={refreshing}
          title={error || refreshLabel}
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            void latency.refreshSegment(segment.forwardId, segment.id);
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`}
          />
          <span>{tr("刷新")}</span>
        </button>
      )}
      {error && (
        <span
          className="max-w-[10rem] truncate text-[0.7rem] text-danger"
          role="status"
          title={error}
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
                <span className="break-all font-mono text-[0.7rem] text-muted-data">
                  {item.entryAddress}
                </span>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-muted-data">
                <span aria-hidden="true">→</span>
                <SegmentGeoFlag
                  code={item.segment.target.countryCode}
                  source={item.segment.target.countrySource}
                />
                <span className="break-all font-mono text-[0.7rem]">
                  {item.targetLabel}
                </span>
                {item.isDomain && item.targetAddress !== item.targetLabel && (
                  <span className="break-all font-mono text-[0.7rem]">
                    → {item.targetAddress}
                  </span>
                )}
              </div>
            </div>
            <SegmentLatencyControl compact item={item} />
          </div>
        ))
      )}
    </div>
  );
}

/** Compact latency rows shared by grouped, compact and table rule lists. */
export function ForwardLatencySummary({
  forwardId,
  variant = "compact",
}: {
  forwardId: number;
  variant?: "compact" | "table";
}) {
  const latency = useNetworkLatency();
  const snapshot = latency?.snapshot ?? null;
  const items = useMemo(
    () => (snapshot ? buildSegmentLatencyItems(snapshot, forwardId) : []),
    [forwardId, snapshot],
  );

  if (!snapshot || items.length === 0) return null;
  const table = variant === "table";

  return (
    <div
      className={
        table
          ? "min-w-[13rem] space-y-1 text-xs"
          : "mt-1 flex flex-wrap justify-center gap-1"
      }
      data-forward-id={forwardId}
      data-testid="forward-latency-summary"
    >
      {items.map((item) => (
        <div
          key={item.segment.id}
          className={
            table
              ? "flex flex-wrap items-center gap-1 rounded-md bg-default-50 px-1.5 py-1"
              : "inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-default-50 px-1.5 py-0.5 text-[0.7rem] text-muted-data"
          }
          data-forward-id={forwardId}
          data-segment-id={item.segment.id}
          data-testid="forward-latency-segment"
        >
          <SegmentGeoFlag
            code={item.segment.entry.countryCode}
            source={item.segment.entry.countrySource}
          />
          <span className="min-w-0 break-all font-mono">{item.entryLabel}</span>
          <span aria-hidden="true">→</span>
          <SegmentGeoFlag
            code={item.segment.target.countryCode}
            source={item.segment.target.countrySource}
          />
          <span className="min-w-0 break-all font-mono">
            {item.targetLabel}
          </span>
          {item.isDomain && item.targetAddress !== item.targetLabel && (
            <span className="min-w-0 break-all font-mono">
              → {item.targetAddress}
            </span>
          )}
          <SegmentLatencyControl compact item={item} />
        </div>
      ))}
    </div>
  );
}
