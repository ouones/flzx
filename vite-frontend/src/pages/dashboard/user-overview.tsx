import type { ForwardApiItem } from "@/api/types";
import type { UserPackageApiData } from "@/api";

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  Activity,
  AlertTriangle,
  ChevronRight,
  Gauge,
  GitBranch,
  Link2,
} from "lucide-react";

import { OverviewCard, OverviewHeader, ForwardSummary } from "./overview-parts";

import { GeoAttribution } from "@/components/country";
import { NetworkGlobe } from "@/components/globe/network-globe";
import {
  selectionMatchesForward,
  selectionMatchesTunnelIds,
} from "@/components/globe/model";
import { usePageGlobe } from "@/components/globe/use-page-globe";
import { getForwardList, getUserPackage } from "@/api";
import { HourlyFlowChart } from "@/components/hourly-flow-chart";
import { PageLoadingState } from "@/components/page-state";
import {
  markPageCached,
  pageCached,
  useCachedState,
} from "@/hooks/use-cached-state";
import { useVisiblePolling } from "@/hooks/use-visible-polling";
import { useI18n } from "@/i18n";
import {
  formatPortRanges,
  tunnelPortRanges,
} from "@/pages/forward/port-ranges";
import { Button } from "@/shadcn-bridge/heroui/button";
import { formatTraffic, formatTrafficCompact } from "@/utils/traffic";

const PAGE = "user-overview";

/** Normal user overview: real traffic chart, tunnels, and forwards. */
export function UserOverview() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [loading, setLoading] = useState(() => !pageCached(PAGE));
  const [refreshing, setRefreshing] = useState(false);
  const [pkg, setPkg] = useCachedState<UserPackageApiData | null>(
    PAGE,
    "pkg",
    null,
  );
  const [forwards, setForwards] = useCachedState<ForwardApiItem[]>(
    PAGE,
    "forwards",
    [],
  );

  const { networkSnapshot, globeModel, globeSelection, setGlobeSelection } =
    usePageGlobe();
  const loadPending = useRef(0);

  const load = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;

      if (silent && loadPending.current > 0) return;
      loadPending.current += 1;
      if (!silent) setRefreshing(true);
      try {
        const [pkgRes, fwdRes] = await Promise.all([
          getUserPackage().catch(() => null),
          getForwardList().catch(() => null),
        ]);

        if (pkgRes?.code === 0 && pkgRes.data) {
          setPkg(pkgRes.data);
        } else if (!silent && pkgRes?.msg) {
          toast.error(pkgRes.msg);
        }

        if (fwdRes?.code === 0) {
          setForwards(fwdRes.data ?? []);
        }
        markPageCached(PAGE);
      } finally {
        loadPending.current -= 1;
        setLoading(false);
        if (!silent) setRefreshing(false);
      }
    },
    [setForwards, setPkg],
  );

  useEffect(() => {
    void load({ silent: pageCached(PAGE) });
  }, [load]);

  useVisiblePolling(
    useCallback(() => load({ silent: true }), [load]),
    30_000,
  );

  if (loading) return <PageLoadingState message="正在加载..." />;

  const userInfo = pkg?.userInfo;
  const hasGlobeFilter = Boolean(globeSelection);
  const globeForwardIds = globeSelection
    ? selectionMatchesForward(globeModel, globeSelection)
    : null;
  const globeTunnelIds = globeSelection
    ? selectionMatchesTunnelIds(globeModel, globeSelection)
    : null;
  const allTunnels = pkg?.tunnels ?? [];
  const allTunnelPermissions = pkg?.tunnelPermissions ?? [];
  const visibleForwards = globeForwardIds
    ? forwards.filter((forward) => globeForwardIds.has(forward.id))
    : forwards;
  const tunnels = globeTunnelIds
    ? allTunnels.filter((tunnel) =>
        globeTunnelIds.has(tunnel.tunnelId ?? tunnel.id),
      )
    : allTunnels;
  const tunnelPermissions = globeTunnelIds
    ? allTunnelPermissions.filter((perm) => globeTunnelIds.has(perm.tunnelId))
    : allTunnelPermissions;
  const statisticsFlows = pkg?.statisticsFlows ?? [];

  const inFlow = userInfo?.inFlow ?? 0;
  const outFlow = userInfo?.outFlow ?? 0;
  const forwardCount = hasGlobeFilter
    ? visibleForwards.length
    : forwards.length || userInfo?.forwardCount || 0;
  const activeForwards = visibleForwards.filter((f) => f.status === 1);
  const pausedForwards = visibleForwards.length - activeForwards.length;

  const total24h = statisticsFlows.reduce(
    (acc, item) => acc + Math.max(0, item.flow || 0),
    0,
  );
  let peak24hFlow = 0;
  let peak24hLabel = "";

  for (const item of statisticsFlows) {
    const flow = Math.max(0, item.flow || 0);

    if (flow > peak24hFlow) {
      peak24hFlow = flow;
      peak24hLabel =
        typeof item.timestamp === "number" && item.timestamp > 0
          ? `${String(new Date(item.timestamp).getHours()).padStart(2, "0")}:00`
          : item.time || "";
    }
  }

  const alerts: string[] = [];

  if (userInfo?.status === 0) {
    alerts.push(t("账号当前已停用，请联系管理员"));
  }

  const tunnelSummaryById = new Map(
    tunnels.map((item) => [item.tunnelId ?? item.id, item] as const),
  );
  const forwardCountByTunnel = new Map<number, number>();

  for (const f of visibleForwards) {
    if (f.tunnelId) {
      forwardCountByTunnel.set(
        f.tunnelId,
        (forwardCountByTunnel.get(f.tunnelId) ?? 0) + 1,
      );
    }
  }

  return (
    <div className="space-y-4 px-4 py-6 lg:px-10 lg:py-8">
      <OverviewHeader
        action={
          <Button
            aria-label={t("管理转发")}
            className="h-10 gap-1.5 rounded-lg text-[0.8125rem] max-[360px]:w-10 max-[360px]:p-0 sm:h-9"
            size="sm"
            variant="bordered"
            onPress={() => navigate("/forward")}
          >
            <Link2 className="h-4 w-4" />
            <span className="hidden min-[360px]:inline">{t("管理转发")}</span>
          </Button>
        }
        refreshing={refreshing}
        username={userInfo?.name}
        onRefresh={() => void load()}
      />

      {/* Account Alert Banner */}
      {alerts.length > 0 && (
        <section className="phone-card phone-card-fill overflow-hidden rounded-xl border border-warning-200 bg-warning-50/70 px-4 py-3 dark:border-warning-900/50 dark:bg-warning-950/25">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-600 dark:text-warning" />
            <div className="space-y-1 text-xs text-foreground">
              {alerts.map((msg) => (
                <p key={msg} className="font-medium">
                  {msg}
                </p>
              ))}
            </div>
          </div>
        </section>
      )}

      <NetworkGlobe
        model={globeModel}
        pageKey="overview"
        scope={networkSnapshot?.scope}
        selection={globeSelection}
        size="large"
        onSelectionChange={setGlobeSelection}
      />
      <GeoAttribution className="mt-1" />

      {/* Traffic KPI Bar */}
      <div className="phone-card grid grid-cols-1 gap-px overflow-hidden rounded-xl bg-divider shadow-panel sm:grid-cols-3">
        <div className="flex min-w-0 flex-col justify-between bg-content1 px-3 py-3 sm:px-4 sm:py-3.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-default-500">
            <Gauge className="h-3.5 w-3.5 text-muted-data" />
            {t("累计流量")}
          </div>
          <div className="mt-2 text-lg font-semibold tabular-nums tracking-tight text-foreground sm:text-xl">
            {formatTrafficCompact(inFlow + outFlow)}
          </div>
          <div className="mt-2 text-xs tabular-nums text-muted-data">
            {`↑ ${formatTraffic(inFlow)} ↓ ${formatTraffic(outFlow)}`}
          </div>
        </div>

        <button
          className="group flex min-w-0 flex-col justify-between bg-content1 px-3 py-3 text-left transition-colors hover:bg-default-50/80 sm:px-4 sm:py-3.5"
          type="button"
          onClick={() => navigate("/forward")}
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-default-500">
            <span className="flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 text-muted-data group-hover:text-foreground" />
              {t("转发规则")}
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-default-300 transition-transform motion-safe:group-hover:translate-x-0.5 group-hover:text-foreground" />
          </div>
          <div className="mt-2 text-lg font-semibold tabular-nums tracking-tight text-foreground sm:text-xl">
            {forwardCount}
          </div>
          <div className="mt-2 text-xs text-muted-data">
            {visibleForwards.length === 0
              ? hasGlobeFilter
                ? t("没有匹配的规则")
                : t("还没有转发规则")
              : pausedForwards > 0
                ? t("{count} 条已暂停", { count: pausedForwards })
                : t("全部正常")}
          </div>
        </button>

        <div className="flex min-w-0 flex-col justify-between bg-content1 px-3 py-3 sm:px-4 sm:py-3.5">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-default-500">
            <span className="flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-muted-data" />
              {t("近 24 小时")}
            </span>
            <span
              className="rounded bg-default-100 px-1 py-0.5 text-[0.6rem] font-normal text-muted-data"
              data-testid="user-24h-scope"
            >
              {t("当前账号 · 不受地图筛选影响")}
            </span>
          </div>
          <div className="mt-2 text-lg font-semibold tabular-nums tracking-tight text-foreground sm:text-xl">
            {formatTrafficCompact(total24h)}
          </div>
          <div
            className="mt-2 text-xs tabular-nums text-muted-data"
            data-testid="user-24h-peak"
          >
            {peak24hFlow > 0
              ? `${t("峰值")} ${formatTrafficCompact(peak24hFlow)}${peak24hLabel ? ` (${peak24hLabel})` : ""}`
              : t("近 24 小时暂无流量记录")}
          </div>
        </div>
      </div>

      {/* Main 2-Column Bento */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
        <div className="space-y-4 lg:col-span-7">
          <OverviewCard title={t("24 小时流量统计")}>
            <HourlyFlowChart
              flows={statisticsFlows}
              height={144}
              scopeNote={t("当前账号 · 全量 · 不受地图筛选影响")}
            />
          </OverviewCard>

          <ForwardSummary
            activeCount={activeForwards.length}
            emptyText={
              hasGlobeFilter ? t("没有匹配的规则") : t("还没有转发规则")
            }
            forwards={visibleForwards}
            title={t("我的转发")}
          />
        </div>

        <div className="space-y-4 lg:col-span-5">
          <OverviewCard
            badge={
              <span className="text-xs tabular-nums text-muted-data">
                {tunnelPermissions.length > 0
                  ? tunnelPermissions.length
                  : tunnels.length}
              </span>
            }
            title={t("可用隧道")}
          >
            {tunnelPermissions.length > 0 ? (
              <div className="space-y-2.5">
                {tunnelPermissions.map((perm) => {
                  const summary = tunnelSummaryById.get(perm.tunnelId);
                  const ports = formatPortRanges(tunnelPortRanges(summary));
                  const usedCount =
                    perm.forwardCount ??
                    forwardCountByTunnel.get(perm.tunnelId) ??
                    0;

                  return (
                    <button
                      key={perm.id}
                      className="w-full rounded-lg border border-divider/80 bg-default-50/50 px-3 py-2.5 text-left transition-colors hover:border-default-400 hover:bg-default-50 dark:bg-default-100/20 space-y-2"
                      type="button"
                      onClick={() => navigate("/forward")}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                          <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-data" />
                          <span className="truncate">{perm.tunnelName}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {perm.status === 0 && (
                            <span className="rounded bg-danger/10 px-1.5 py-0.5 text-xs font-medium text-danger">
                              {t("已停用")}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-data">
                        <span>{ports ? `${t("端口")} ${ports}` : ""}</span>
                        <span>{t("{count} 条转发", { count: usedCount })}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : tunnels.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-data">
                {hasGlobeFilter ? t("没有匹配的隧道") : t("暂未分配可用隧道")}
              </p>
            ) : (
              <div className="space-y-2">
                {tunnels.map((tun) => {
                  const tunnelId = tun.tunnelId ?? tun.id;
                  const label = tun.tunnelName || tun.name;
                  const ports = formatPortRanges(tunnelPortRanges(tun));
                  const usedCount = forwardCountByTunnel.get(tunnelId) ?? 0;

                  return (
                    <button
                      key={`${tunnelId}-${label}`}
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-divider/80 bg-default-50/50 px-3 py-2.5 text-left transition-colors hover:border-default-400 hover:bg-default-50 dark:bg-default-100/20"
                      type="button"
                      onClick={() => navigate("/forward")}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-data" />
                          <span className="truncate">{label}</span>
                        </div>
                        {ports && (
                          <div className="mt-0.5 font-mono text-xs tabular-nums text-muted-data">
                            {t("端口")} {ports}
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 rounded bg-content1 px-1.5 py-0.5 text-xs tabular-nums text-default-500">
                        {t("{count} 条转发", { count: usedCount })}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </OverviewCard>

          <OverviewCard title={t("账号详情")}>
            <dl className="divide-y divide-divider/70 text-xs">
              <div className="flex items-center justify-between gap-3 py-2 first:pt-0">
                <dt className="text-muted-data">{t("账号状态")}</dt>
                <dd className="font-medium text-foreground">
                  {userInfo?.status === 0 ? t("已停用") : t("正常")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2 last:pb-0">
                <dt className="text-muted-data">{t("真实流量")}</dt>
                <dd className="font-mono tabular-nums text-foreground">
                  ↑ {formatTraffic(inFlow)} ↓ {formatTraffic(outFlow)}
                </dd>
              </div>
            </dl>
          </OverviewCard>
        </div>
      </div>
    </div>
  );
}
