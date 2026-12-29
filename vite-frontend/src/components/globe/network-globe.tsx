import type { GlobeModel, GlobeSelection } from "./model.ts";
import type { ReactNode } from "react";

import { Component, lazy, Suspense, useMemo, useState } from "react";

import {
  formatGlobeLineSummary,
  globeLineSummary,
  selectionLabel,
  toggleGlobeSelection,
  unlocatedNodeCount,
} from "./model.ts";
import { useGlobeCollapsed } from "./use-globe-collapsed";

import { CountryFlag } from "@/components/country";
import { GlobeNodeIcon } from "@/components/globe/node-type-icon";
import { useI18n } from "@/i18n";

const GlobeView = lazy(() => import("./globe-view.tsx"));

function GlobeFallbackList({
  model,
  selection,
  onSelectionChange,
}: {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (next: GlobeSelection | null) => void;
}) {
  const { t } = useI18n();
  const pick = (next: GlobeSelection) =>
    onSelectionChange(toggleGlobeSelection(selection, next));

  return (
    <div
      className="space-y-3 px-3 py-3 sm:px-4"
      data-testid="network-globe-fallback"
    >
      <p className="text-xs text-muted-data">
        {t("图形绘制不可用，已保留等价的地图筛选列表。")}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {model.serverRegions.map((region) => {
          const active =
            selection?.kind === "region" &&
            selection.regionCode === region.regionCode;

          return (
            <button
              key={region.regionCode}
              aria-pressed={active}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-divider text-default-700 hover:bg-default-100"
              }`}
              data-globe-fallback-region={region.regionCode}
              type="button"
              onClick={() =>
                pick({ kind: "region", regionCode: region.regionCode })
              }
            >
              <CountryFlag code={region.regionCode} />
              {region.name} · {region.nodeCount}
            </button>
          );
        })}
        {unlocatedNodeCount(model) > 0 && (
          <button
            aria-pressed={selection?.kind === "unlocated"}
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
              selection?.kind === "unlocated"
                ? "border-primary bg-primary/10 font-medium text-foreground"
                : "border-divider text-default-700 hover:bg-default-100"
            }`}
            type="button"
            onClick={() => pick({ kind: "unlocated" })}
          >
            {t("未定位")} · {unlocatedNodeCount(model)}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {model.servers.map((server) => {
          const active =
            selection?.kind === "server" && selection.serverId === server.id;

          return (
            <button
              key={server.id}
              aria-pressed={active}
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-divider text-default-700 hover:bg-default-100"
              }`}
              data-globe-fallback-server={server.id}
              type="button"
              onClick={() => pick({ kind: "server", serverId: server.id })}
            >
              {server.name}
              {server.offline ? ` · ${t("离线")}` : ""}
            </button>
          );
        })}
      </div>
      {model.lines.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {model.lines.map((line) => {
            const active =
              selection?.kind === "line" &&
              selection.from === line.from &&
              selection.to === line.to;

            return (
              <button
                key={line.key}
                aria-pressed={active}
                className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${
                  active
                    ? "border-primary bg-primary/10 font-medium text-foreground"
                    : "border-divider text-default-700 hover:bg-default-100"
                }`}
                data-globe-fallback-line={line.key}
                data-globe-line-latency={formatGlobeLineSummary(
                  globeLineSummary(line, selection),
                )}
                type="button"
                onClick={() =>
                  pick({ kind: "line", from: line.from, to: line.to })
                }
              >
                {selectionLabel(model, {
                  kind: "line",
                  from: line.from,
                  to: line.to,
                })}{" "}
                · {formatGlobeLineSummary(globeLineSummary(line, selection))} ·{" "}
                {line.members.length}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

class GlobeErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; resetKey: string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(prevProps: {
    children: ReactNode;
    fallback: ReactNode;
    resetKey: string;
  }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export interface NetworkGlobeProps {
  pageKey: string;
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (selection: GlobeSelection | null) => void;
  scope?: "full" | "visible";
  size?: "compact" | "large";
  title?: string;
  className?: string;
}

/** Shared collapsible dotted globe panel for the network-related pages. */
export function NetworkGlobe({
  pageKey,
  model,
  selection,
  onSelectionChange,
  scope = "full",
  size = "compact",
  title,
  className = "",
}: NetworkGlobeProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useGlobeCollapsed(pageKey);
  const [failed, setFailed] = useState(false);
  const label = useMemo(
    () => selectionLabel(model, selection),
    [model, selection],
  );
  const unlocatedCount = unlocatedNodeCount(model);
  const externalCount = model.externalNodes.length;
  const heading = title ?? t("全球链路");

  const clearFilter = () => onSelectionChange(null);
  const toggleUnlocated = () =>
    onSelectionChange(toggleGlobeSelection(selection, { kind: "unlocated" }));

  return (
    <section
      className={`overflow-hidden rounded-xl border border-divider bg-content1 shadow-panel ${className}`}
      data-globe-collapsed={collapsed ? "true" : "false"}
      data-globe-page={pageKey}
      data-globe-size={size}
      data-testid="network-globe"
    >
      <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-foreground">{heading}</span>
          {scope === "visible" && (
            <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[0.65rem] text-warning">
              {t("可见路径")}
            </span>
          )}
          <span className="text-xs tabular-nums text-muted-data">
            {t("{servers} 台服务器 · {regions} 个地区", {
              servers: model.servers.length,
              regions: model.serverRegions.length,
            })}
            {externalCount > 0 &&
              ` · ${t("{count} 个外部节点", { count: externalCount })}`}
          </span>
          {model.serverRegions.length > 0 && (
            <span
              className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-divider bg-default-50 px-1.5 py-0.5 text-[0.65rem] text-muted-data"
              data-testid="globe-legend"
            >
              <span
                className="inline-flex items-center gap-0.5"
                data-globe-legend-kind="server"
              >
                <GlobeNodeIcon
                  className="text-foreground"
                  kind="server"
                  size={12}
                />
                {t("服务器")}
              </span>
              <span
                className="inline-flex items-center gap-0.5"
                data-globe-legend-kind="external"
              >
                <GlobeNodeIcon
                  className="text-foreground"
                  kind="external"
                  size={12}
                />
                {t("外部节点")}
              </span>
            </span>
          )}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          {unlocatedCount > 0 && (
            <button
              aria-pressed={selection?.kind === "unlocated"}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
                selection?.kind === "unlocated"
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-divider text-default-700 hover:bg-default-100"
              }`}
              data-testid="globe-unlocated"
              type="button"
              onClick={toggleUnlocated}
            >
              {t("未定位")} {unlocatedCount}
            </button>
          )}
          <button
            aria-expanded={!collapsed}
            aria-label={collapsed ? t("展开地球") : t("收起地球")}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-divider px-2 text-xs text-default-700 transition-colors hover:bg-default-100"
            type="button"
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? t("展开地球") : t("收起地球")}
          </button>
        </div>
      </div>

      {selection && (
        <div
          className="flex flex-wrap items-center gap-1.5 border-t border-divider bg-default-50/60 px-3 py-1.5 text-xs sm:px-4"
          data-testid="globe-filter-chip"
        >
          <span className="text-muted-data">{t("地图筛选")}</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-default-100 px-1.5 py-0.5 font-medium text-foreground">
            {label}
          </span>
          <button
            aria-label={t("清除地图筛选")}
            className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[0.7rem] text-muted-data transition-colors hover:bg-default-100 hover:text-foreground"
            type="button"
            onClick={clearFilter}
          >
            {t("清除地图筛选")} ×
          </button>
        </div>
      )}

      {!collapsed && (
        <div className="border-t border-divider">
          {failed ? (
            <GlobeFallbackList
              model={model}
              selection={selection}
              onSelectionChange={onSelectionChange}
            />
          ) : (
            <GlobeErrorBoundary
              fallback={
                <GlobeFallbackList
                  model={model}
                  selection={selection}
                  onSelectionChange={onSelectionChange}
                />
              }
              resetKey={`${model.servers.length}:${model.lines.length}`}
            >
              <Suspense
                fallback={
                  <div className="px-3 py-6 text-center text-xs text-muted-data sm:px-4">
                    {t("正在加载地球...")}
                  </div>
                }
              >
                <GlobeView
                  model={model}
                  selection={selection}
                  size={size}
                  onFailure={() => setFailed(true)}
                  onSelectionChange={onSelectionChange}
                />
              </Suspense>
            </GlobeErrorBoundary>
          )}
        </div>
      )}
    </section>
  );
}
