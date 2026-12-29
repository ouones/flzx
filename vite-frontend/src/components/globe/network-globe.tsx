import type { GlobeModel, GlobeSelection } from "./model.ts";
import type { ReactNode } from "react";

import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  MAP_ROUTE_STATUS_COLOR,
  MAP_ROUTE_STATUS_LABEL,
  type MapRouteStatus,
} from "../map/map-status.ts";

import {
  formatGlobeLineSummary,
  globeLineRuleCount,
  globeLineSummary,
  lineSelectionForFilter,
  selectionLabel,
  toggleGlobeSelection,
  uniqueExternalHosts,
  unlocatedNodeCount,
} from "./model.ts";
import { useGlobeCollapsed } from "./use-globe-collapsed";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";

const MapView = lazy(() => import("../map/map-view.tsx"));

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
        {model.regions.map((region) => {
          const active =
            selection?.kind === "region" &&
            selection.regionCode === region.regionCode &&
            !selection.marker;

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
        {model.externalRegions.map((region) => {
          const active =
            selection?.kind === "region" &&
            selection.regionCode === region.regionCode &&
            selection.marker === "external";

          return (
            <button
              key={`external:${region.regionCode}`}
              aria-pressed={active}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-divider text-default-700 hover:bg-default-100"
              }`}
              data-globe-fallback-external-region={region.regionCode}
              type="button"
              onClick={() =>
                pick({
                  kind: "region",
                  regionCode: region.regionCode,
                  marker: "external",
                })
              }
            >
              <CountryFlag code={region.regionCode} />
              {region.name} · {t("{count} 个主机", { count: region.hostCount })}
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
                onClick={() => pick(lineSelectionForFilter(line, selection))}
              >
                {selectionLabel(model, {
                  kind: "line",
                  from: line.from,
                  to: line.to,
                })}{" "}
                · {formatGlobeLineSummary(globeLineSummary(line, selection))} ·{" "}
                {globeLineRuleCount(line)}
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

/** Shared collapsible Pacific-centred map panel for the network-related pages. */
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
  const [showAllRoutes, setShowAllRoutes] = useState(false);
  const preSelectionShowAllRoutes = useRef(false);
  const previousSelectionRef = useRef(selection);
  const label = useMemo(
    () => selectionLabel(model, selection),
    [model, selection],
  );
  const unlocatedCount = unlocatedNodeCount(model);
  const externalCount = uniqueExternalHosts(model.externalNodes).length;
  const heading = title ?? t("全球链路");

  const handleSelectionChange = (next: GlobeSelection | null) => {
    if (!selection && next) {
      preSelectionShowAllRoutes.current = showAllRoutes;
    }
    onSelectionChange(next);
  };

  useEffect(() => {
    if (previousSelectionRef.current && !selection) {
      setShowAllRoutes(preSelectionShowAllRoutes.current);
    }
    previousSelectionRef.current = selection;
  }, [selection]);
  const clearSelection = () => handleSelectionChange(null);
  const resetMap = () => {
    onSelectionChange(null);
    preSelectionShowAllRoutes.current = false;
    setShowAllRoutes(false);
  };
  const toggleAllRoutes = () => {
    setShowAllRoutes((value) => !value);
  };
  const toggleUnlocated = () =>
    handleSelectionChange(
      toggleGlobeSelection(selection, { kind: "unlocated" }),
    );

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
          <span
            className="text-xs tabular-nums text-muted-data"
            data-testid="globe-summary"
          >
            {t(
              "{servers} 台服务器 · {regions} 个地区 · {external} 个外部节点",
              {
                servers: model.servers.length,
                regions: model.regions.length,
                external: externalCount,
              },
            )}
          </span>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            aria-pressed={showAllRoutes}
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
              showAllRoutes
                ? "border-primary bg-primary/10 font-medium text-foreground"
                : "border-divider text-default-700 hover:bg-default-100"
            }`}
            data-testid="globe-toggle-routes"
            type="button"
            onClick={toggleAllRoutes}
          >
            {t("显示全部线路")}
          </button>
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
            aria-label={collapsed ? t("展开地图") : t("收起地图")}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-divider px-2 text-xs text-default-700 transition-colors hover:bg-default-100"
            type="button"
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? t("展开地图") : t("收起地图")}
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
            onClick={clearSelection}
          >
            {t("清除地图筛选")} ×
          </button>
        </div>
      )}

      {!collapsed && (
        <div className="border-t border-divider">
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-divider/70 px-3 py-1.5 text-[0.65rem] text-muted-data sm:px-4"
            data-testid="globe-legend"
          >
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-success ring-[3px] ring-success/25"
                data-testid="globe-legend-dot"
              />
              <span>{t("服务器地区")}</span>
            </span>
            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span
                className="inline-flex items-center gap-1"
                data-testid="globe-legend-online"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-success"
                />
                <span>{t("全部在线")}</span>
              </span>
              <span
                className="inline-flex items-center gap-1"
                data-testid="globe-legend-partial"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-warning"
                />
                <span>{t("部分离线")}</span>
              </span>
              <span
                className="inline-flex items-center gap-1"
                data-testid="globe-legend-offline"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-danger"
                />
                <span>{t("全部离线")}</span>
              </span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 shrink-0 rotate-45 bg-warning"
                data-testid="globe-legend-external"
              />
              <span>{t("外部节点")}</span>
            </span>
            <span
              className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5"
              data-testid="globe-route-legend"
            >
              {(
                [
                  "success",
                  "failure",
                  "idle",
                  "paused",
                  "mixed",
                ] as MapRouteStatus[]
              ).map((status) => (
                <span
                  key={status}
                  className="inline-flex items-center gap-1"
                  data-globe-route-legend={status}
                >
                  <span
                    aria-hidden="true"
                    className="inline-block w-4 border-t-2"
                    style={{
                      borderTopColor: MAP_ROUTE_STATUS_COLOR[status],
                      borderTopStyle: status === "paused" ? "dashed" : "solid",
                    }}
                  />
                  <span>{t(MAP_ROUTE_STATUS_LABEL[status])}</span>
                </span>
              ))}
            </span>
          </div>
          <GlobeErrorBoundary
            fallback={
              <GlobeFallbackList
                model={model}
                selection={selection}
                onSelectionChange={handleSelectionChange}
              />
            }
            resetKey={`${model.servers.length}:${model.lines.length}`}
          >
            <Suspense
              fallback={
                <div
                  className={`flex w-full items-center justify-center text-xs text-muted-data ${
                    size === "large"
                      ? "aspect-[1000/480] max-h-[470px] min-h-[260px]"
                      : "aspect-[1000/480] max-h-[320px] min-h-[220px]"
                  }`}
                >
                  {t("正在加载地图...")}
                </div>
              }
            >
              <MapView
                model={model}
                selection={selection}
                showAllRoutes={showAllRoutes}
                size={size}
                onBlankClear={clearSelection}
                onReset={resetMap}
                onSelectionChange={handleSelectionChange}
              />
            </Suspense>
          </GlobeErrorBoundary>
        </div>
      )}
    </section>
  );
}
