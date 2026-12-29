import type {
  ForwardApiItem,
  NodeApiItem,
  StatisticsFlowApiItem,
  TunnelApiItem,
} from "@/api/types";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ChevronRight,
  GitBranch,
  Link2,
  Server,
  Settings,
} from "lucide-react";

import { ExpiryReminders, type ExpiryReminder } from "./expiry-reminders";
import {
  OverviewCard,
  OverviewHeader,
  ForwardSummary,
  MoreLink,
} from "./overview-parts";

import { GeoAttribution } from "@/components/country";
import { NetworkGlobe } from "@/components/globe/network-globe";
import {
  selectionMatchesForward,
  selectionMatchesServer,
  selectionMatchesTunnelIds,
} from "@/components/globe/model";
import { usePageGlobe } from "@/components/globe/use-page-globe";
import { useVisiblePolling } from "@/hooks/use-visible-polling";
import {
  getFlowStatistics,
  getForwardList,
  getNodeList,
  getTunnelList,
} from "@/api";
import {
  HourlyFlowChart,
  HourlyFlowPreview,
} from "@/components/hourly-flow-chart";
import { PageSearch } from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import {
  markPageCached,
  pageCached,
  useCachedState,
} from "@/hooks/use-cached-state";
import { useI18n } from "@/i18n";
import { getNodeExpiryReminder } from "@/pages/node/renewal";
import { Button } from "@/shadcn-bridge/heroui/button";
import { formatTraffic } from "@/utils/traffic";
import {
  filterOverviewForwards,
  filterOverviewNodes,
  filterOverviewTunnels,
} from "@/utils/overview-search";

/** One problem; problems of the same kind are shown as one group. */
interface Issue {
  kind: IssueKind;
  level: "danger" | "warning";
  name: string;
}

type IssueKind = "offline" | "expired" | "expiring";

const KINDS: Record<
  IssueKind,
  { labelKey: string; hint: string; path: string }
> = {
  offline: {
    labelKey: "{count} 个服务器离线",
    hint: "agent 没有连接面板，检查服务器上的 agent 是否在运行",
    path: "/node",
  },
  expired: {
    labelKey: "{count} 个服务器已到期",
    hint: "续费后在服务器里更新到期时间",
    path: "/node",
  },
  expiring: {
    labelKey: "{count} 个服务器即将到期",
    hint: "3 天内到期",
    path: "/node",
  },
};

function MetricCell({
  icon,
  label,
  value,
  total,
  foot,
  footTone,
  footRight,
  onPress,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  total?: number;
  foot: string;
  footTone?: "danger" | "warning" | "success";
  footRight?: string;
  onPress: () => void;
  testId?: string;
}) {
  const dotTone =
    footTone === "danger"
      ? "bg-danger"
      : footTone === "warning"
        ? "bg-warning"
        : footTone === "success"
          ? "bg-success"
          : "bg-default-300";

  return (
    <button
      className="group flex min-w-0 flex-col gap-1 border-l border-border px-2.5 py-3 text-left transition-colors first:border-l-0 hover:bg-content1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:bg-default-100 min-[360px]:px-3.5 sm:gap-1.5 sm:px-5 sm:py-4"
      data-testid={testId}
      type="button"
      onClick={onPress}
    >
      <span className="flex items-center gap-1 text-xs font-medium text-default-700 sm:gap-2 sm:text-sm">
        <span className="hidden size-6 place-items-center rounded-md bg-default-100 text-muted-data sm:grid [&>svg]:size-4">
          {icon}
        </span>
        {label}
        <ChevronRight className="ml-auto size-4 shrink-0 text-muted-data transition-[translate,color] group-hover:text-foreground motion-safe:group-hover:translate-x-0.5" />
      </span>

      <span className="flex flex-wrap items-baseline gap-x-1 tabular-nums">
        <span className="text-2xl font-semibold tracking-tight text-foreground sm:text-[1.75rem] sm:leading-8">
          {value}
        </span>
        {total !== undefined && (
          <span className="whitespace-nowrap text-xs text-muted-data sm:ml-0.5 sm:text-base">
            / {total}
          </span>
        )}
      </span>

      <span className="flex flex-wrap items-center justify-between gap-x-1 text-xs tabular-nums text-muted-data">
        <span
          className={`flex items-center gap-1 sm:gap-1.5 ${
            footTone === "danger"
              ? "text-danger-700 dark:text-danger-400"
              : footTone === "warning"
                ? "text-warning-700 dark:text-warning"
                : ""
          }`}
        >
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotTone}`} />
          {foot}
        </span>
        {footRight && <span>{footRight}</span>}
      </span>
    </button>
  );
}

const PAGE = "admin-overview";

/** The admin's overview: health of servers → tunnels → forwards. */
export function AdminOverview() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [loading, setLoading] = useState(() => !pageCached(PAGE));
  const [refreshing, setRefreshing] = useState(false);
  const [nodes, setNodes] = useCachedState<NodeApiItem[]>(PAGE, "nodes", []);
  const [tunnels, setTunnels] = useCachedState<TunnelApiItem[]>(
    PAGE,
    "tunnels",
    [],
  );
  const [forwards, setForwards] = useCachedState<ForwardApiItem[]>(
    PAGE,
    "forwards",
    [],
  );
  const [statisticsFlows, setStatisticsFlows] = useCachedState<
    StatisticsFlowApiItem[]
  >(PAGE, "statisticsFlows", []);
  const [searchKeyword, setSearchKeyword] = useCachedState<string>(
    PAGE,
    "searchKeyword",
    "",
  );

  const { networkSnapshot, globeModel, globeSelection, setGlobeSelection } =
    usePageGlobe();
  const globeForwardIds = useMemo(
    () =>
      globeSelection
        ? selectionMatchesForward(globeModel, globeSelection)
        : null,
    [globeModel, globeSelection],
  );
  const globeTunnelIds = useMemo(
    () =>
      globeSelection
        ? selectionMatchesTunnelIds(globeModel, globeSelection)
        : null,
    [globeModel, globeSelection],
  );
  const nodeNameById = useMemo(
    () => new Map(nodes.map((node) => [node.id, node.name])),
    [nodes],
  );
  const globeServerIds = useMemo(
    () =>
      globeSelection
        ? new Set(
            globeModel.servers
              .filter((server) =>
                selectionMatchesServer(globeModel, globeSelection, server.id),
              )
              .map((server) => server.id),
          )
        : null,
    [globeModel, globeSelection],
  );

  const loadPending = useRef(0);
  const trafficRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false;

    if (silent && loadPending.current > 0) return;
    loadPending.current += 1;
    if (!silent) setRefreshing(true);
    try {
      const [n, tun, fwd, stats] = await Promise.all([
        getNodeList().catch(() => null),
        getTunnelList().catch(() => null),
        getForwardList().catch(() => null),
        getFlowStatistics().catch(() => null),
      ]);

      if (n?.code === 0) setNodes(n.data ?? []);
      if (tun?.code === 0) setTunnels(tun.data ?? []);
      if (fwd?.code === 0) setForwards(fwd.data ?? []);
      if (stats?.code === 0) setStatisticsFlows(stats.data ?? []);
      markPageCached(PAGE);
    } finally {
      loadPending.current -= 1;
      setLoading(false);
      if (!silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load({ silent: pageCached(PAGE) });
  }, [load]);
  useVisiblePolling(
    useCallback(() => load({ silent: true }), [load]),
    30_000,
  );

  if (loading) return <PageLoadingState message="正在加载..." />;

  const hasGlobeFilter = Boolean(globeSelection);
  const hasSearch = searchKeyword.trim().length > 0;
  const hasOverviewFilter = hasGlobeFilter || hasSearch;
  const searchedNodes = filterOverviewNodes(nodes, searchKeyword);
  const searchedForwards = filterOverviewForwards(forwards, searchKeyword);
  const searchedTunnels = filterOverviewTunnels(
    tunnels,
    searchKeyword,
    nodeNameById,
  );
  const visibleNodes = globeServerIds
    ? searchedNodes.filter((node) => globeServerIds.has(node.id))
    : searchedNodes;
  const visibleForwards = globeForwardIds
    ? searchedForwards.filter((forward) => globeForwardIds.has(forward.id))
    : searchedForwards;
  const visibleTunnels = globeTunnelIds
    ? searchedTunnels.filter((tunnel) => globeTunnelIds.has(tunnel.id))
    : searchedTunnels;
  const now = Date.now();
  const online = visibleNodes.filter((n) => n.status === 1).length;
  const activeForwards = visibleForwards.filter((f) => f.status === 1);
  const pausedForwards = visibleForwards.length - activeForwards.length;
  const tunnelCountByNode = new Map<number, number>();

  for (const tun of visibleTunnels) {
    const seen = new Set<number>();

    if (tun.entryNodeId) seen.add(tun.entryNodeId);
    for (const item of tun.inNodeId ?? []) {
      if (item.nodeId) seen.add(item.nodeId);
    }
    for (const nodeId of seen) {
      tunnelCountByNode.set(nodeId, (tunnelCountByNode.get(nodeId) ?? 0) + 1);
    }
  }

  const issues: Issue[] = [];
  const reminders: ExpiryReminder[] = [];

  for (const n of visibleNodes) {
    if (n.status !== 1) {
      issues.push({
        kind: "offline",
        level: "danger",
        name: n.name,
      });
    }
    const reminder = getNodeExpiryReminder(n, now);

    if (!reminder) continue;
    reminders.push({ id: n.id, name: n.name, ...reminder });
    if (reminder.days <= 3) {
      const expired = reminder.days <= 0;

      issues.push({
        kind: expired ? "expired" : "expiring",
        level: expired ? "danger" : "warning",
        name: n.name,
      });
    }
  }

  reminders.sort((a, b) => a.at - b.at);

  const groups = (Object.keys(KINDS) as IssueKind[])
    .map((kind) => {
      const items = issues.filter((i) => i.kind === kind);

      return {
        kind,
        items,
        level: items.some((i) => i.level === "danger") ? "danger" : "warning",
      };
    })
    .filter((g) => g.items.length > 0)
    .sort((a, b) => (a.level === b.level ? 0 : a.level === "danger" ? -1 : 1));

  const forwardIn = visibleForwards.reduce(
    (acc, f) => acc + (f.inFlow ?? 0),
    0,
  );
  const forwardOut = visibleForwards.reduce(
    (acc, f) => acc + (f.outFlow ?? 0),
    0,
  );
  const topForwards = [...visibleForwards]
    .filter((f) => (f.inFlow ?? 0) + (f.outFlow ?? 0) > 0)
    .sort(
      (a, b) =>
        (b.inFlow ?? 0) +
        (b.outFlow ?? 0) -
        ((a.inFlow ?? 0) + (a.outFlow ?? 0)),
    )
    .slice(0, 6);
  const topMax = topForwards[0]
    ? (topForwards[0].inFlow ?? 0) + (topForwards[0].outFlow ?? 0)
    : 1;

  const shownNodes = [...visibleNodes]
    .sort((a, b) => a.status - b.status)
    .slice(0, 8);

  return (
    <div className="space-y-4 px-4 py-6 lg:px-10 lg:py-8">
      <OverviewHeader
        action={
          <Button
            aria-label={t("设置")}
            className="h-10 gap-1.5 rounded-lg text-[0.8125rem] max-sm:w-10 max-sm:p-0 sm:h-9"
            size="sm"
            variant="bordered"
            onPress={() => navigate("/config")}
          >
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">{t("设置")}</span>
          </Button>
        }
        beforeRefresh={<ExpiryReminders reminders={reminders} />}
        refreshing={refreshing}
        onRefresh={() => void load()}
      />

      <div className="flex" data-testid="overview-search">
        <PageSearch
          placeholder={t("搜索服务器、隧道或规则")}
          value={searchKeyword}
          onChange={setSearchKeyword}
        />
      </div>

      <NetworkGlobe
        model={globeModel}
        pageKey="overview"
        scope={networkSnapshot?.scope}
        selection={globeSelection}
        size="large"
        onSelectionChange={setGlobeSelection}
      />
      <GeoAttribution className="mt-1" />

      {groups.length > 0 && (
        <section className="phone-card phone-card-fill overflow-hidden rounded-xl border border-warning-200 bg-content1 dark:border-warning-900/50">
          <div className="flex items-center gap-2 border-b border-divider/80 bg-warning-50/70 px-4 py-2.5 dark:bg-warning-950/25">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning-600 dark:text-warning" />
            <h2 className="text-sm font-semibold text-foreground">
              {t("需要处理")}
            </h2>
            <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium tabular-nums text-warning-700 dark:text-warning">
              {issues.length}
            </span>
          </div>
          <div className="divide-y divide-divider">
            {groups.map((g) => {
              const danger = g.level === "danger";
              const meta = KINDS[g.kind];
              const names = g.items.slice(0, 4).map((it) => it.name);

              return (
                <button
                  key={g.kind}
                  className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-default-50"
                  title={t(meta.hint)}
                  type="button"
                  onClick={() => navigate(meta.path)}
                >
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${danger ? "bg-danger ring-[3px] ring-danger/20" : "bg-warning ring-[3px] ring-warning/20"}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">
                      {t(meta.labelKey, { count: g.items.length })}
                    </span>
                    <span className="block truncate text-xs text-muted-data">
                      {names.join("、")}
                      {g.items.length > names.length &&
                        ` ${t("等 {count} 个", { count: g.items.length })}`}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-data transition-[translate,color] group-hover:text-foreground motion-safe:group-hover:translate-x-0.5" />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Unified Horizontal Metric Bar */}
      <div className="phone-card phone-card-fill grid grid-cols-3 overflow-hidden rounded-xl">
        <MetricCell
          foot={
            visibleNodes.length === 0
              ? hasOverviewFilter
                ? t("没有匹配的服务器")
                : t("暂无服务器")
              : online === visibleNodes.length
                ? t("100% 在线")
                : t("{count} 个离线", {
                    count: visibleNodes.length - online,
                  })
          }
          footRight={
            online < visibleNodes.length
              ? t("{rate}% 在线", {
                  rate: Math.round((online / visibleNodes.length) * 100),
                })
              : undefined
          }
          footTone={
            visibleNodes.length > online
              ? "danger"
              : visibleNodes.length
                ? "success"
                : undefined
          }
          icon={<Server className="h-3.5 w-3.5" />}
          label={t("服务器")}
          testId="overview-metric-servers"
          total={visibleNodes.length}
          value={online}
          onPress={() => navigate("/node")}
        />
        <MetricCell
          foot={
            visibleTunnels.length === 0
              ? hasOverviewFilter
                ? t("没有匹配的隧道")
                : t("暂无隧道")
              : t("全部运行中")
          }
          footTone={visibleTunnels.length > 0 ? "success" : undefined}
          icon={<GitBranch className="h-3.5 w-3.5" />}
          label={t("隧道")}
          testId="overview-metric-tunnels"
          value={visibleTunnels.length}
          onPress={() => navigate("/tunnel")}
        />
        <MetricCell
          foot={
            visibleForwards.length === 0
              ? hasOverviewFilter
                ? t("没有匹配的规则")
                : t("暂无规则")
              : pausedForwards === 0
                ? t("全部正常")
                : t("{count} 条已暂停", { count: pausedForwards })
          }
          footTone={
            pausedForwards > 0
              ? "warning"
              : visibleForwards.length > 0
                ? "success"
                : undefined
          }
          icon={<Link2 className="h-3.5 w-3.5" />}
          label={t("转发规则")}
          testId="overview-metric-forwards"
          total={visibleForwards.length || undefined}
          value={activeForwards.length}
          onPress={() => navigate("/forward")}
        />
        <HourlyFlowPreview
          flows={statisticsFlows}
          scopeNote={t("全局范围 · 真实上传/下载 · 不受地图筛选影响")}
          onPress={() => {
            const chart = trafficRef.current;

            if (!chart) return;
            chart.focus({ preventScroll: true });
            chart.scrollIntoView({
              block: "center",
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
                .matches
                ? "instant"
                : "smooth",
            });
          }}
        />
      </div>

      {/* Main 2-Column Bento Workspace */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
        {/* Left Main Column */}
        <div className="space-y-4 lg:col-span-7">
          {/* Servers Mini Grid */}
          <OverviewCard
            action={<MoreLink onPress={() => navigate("/node")} />}
            badge={
              <span className="text-xs tabular-nums text-muted-data">
                {online}/{visibleNodes.length}
              </span>
            }
            title={t("服务器")}
          >
            {visibleNodes.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-data">
                {hasOverviewFilter ? t("没有匹配的服务器") : t("还没有服务器")}
              </p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-x-6">
                {shownNodes.map((n) => {
                  const upStatus = n.status === 1;
                  const ip = String(n.serverIpV4 || n.serverIp || "");
                  const tunCount = tunnelCountByNode.get(n.id) ?? 0;

                  return (
                    <div
                      key={n.id}
                      className="flex items-center gap-1 border-t border-divider/80"
                    >
                      <button
                        className="flex min-w-0 flex-1 items-start gap-2 rounded-md py-2.5 text-left transition-colors hover:bg-default-50"
                        title={`${n.name} · ${ip || "-"}`}
                        type="button"
                        onClick={() => navigate("/node")}
                      >
                        <span
                          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                            upStatus ? "bg-success" : "bg-danger"
                          }`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-sm font-medium">
                            <span className="truncate">{n.name}</span>
                            <span
                              className={
                                upStatus
                                  ? "sr-only"
                                  : "shrink-0 text-xs text-danger-700 dark:text-danger-400"
                              }
                            >
                              {upStatus ? t("在线") : t("离线")}
                            </span>
                          </span>
                          <span className="mt-0.5 block truncate font-mono text-xs text-muted-data">
                            {ip || "-"}
                          </span>
                        </span>
                      </button>
                      {tunCount > 0 && (
                        <button
                          aria-label={t("{name} 的 {count} 条隧道", {
                            name: n.name,
                            count: tunCount,
                          })}
                          className="flex min-h-10 shrink-0 items-center gap-0.5 rounded-md px-1 text-xs tabular-nums text-muted-data transition-colors hover:bg-default-100 hover:text-foreground"
                          type="button"
                          onClick={() =>
                            navigate("/tunnel", { state: { query: n.name } })
                          }
                        >
                          {t("{count} 隧道", { count: tunCount })}
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </OverviewCard>

          {/* Forwards Snapshot */}
          <ForwardSummary
            activeCount={activeForwards.length}
            emptyText={
              hasOverviewFilter ? t("没有匹配的规则") : t("还没有转发规则")
            }
            forwards={visibleForwards}
            title={t("转发规则")}
          />
        </div>

        {/* Right Side Column */}
        <div className="space-y-4 lg:col-span-5">
          {/* Traffic Summary + 24h Chart + Top Forwards */}
          <OverviewCard
            action={<MoreLink onPress={() => navigate("/forward")} />}
            title={t("流量统计")}
          >
            <div className="mb-4 border-t border-divider/80 pt-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-data">
                <span>{t("可见规则累计真实流量")}</span>
                {hasOverviewFilter && (
                  <span
                    className="rounded bg-primary/10 px-1 py-0.5 text-[0.62rem] text-primary"
                    data-testid="overview-filtered-traffic-scope"
                  >
                    {t("按当前筛选的可见规则")}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 tabular-nums">
                <div className="text-2xl font-semibold tracking-tight text-foreground">
                  {formatTraffic(forwardIn + forwardOut)}
                </div>
                <div className="flex flex-wrap gap-x-3 text-xs text-muted-data">
                  <span className="whitespace-nowrap">
                    ↑ {formatTraffic(forwardIn)}
                  </span>
                  <span className="whitespace-nowrap">
                    ↓ {formatTraffic(forwardOut)}
                  </span>
                </div>
              </div>
            </div>

            <div
              ref={trafficRef}
              className="mb-4 border-b border-divider/70 pb-3.5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              tabIndex={-1}
            >
              <HourlyFlowChart
                flows={statisticsFlows}
                height={116}
                scopeNote={t("全局范围 · 所有节点 · 不受地图筛选影响")}
              />
              <p
                className="mt-1.5 text-[0.7rem] leading-4 text-muted-data"
                data-testid="overview-traffic-scope-note"
              >
                {t(
                  "真实上传与下载流量：按节点采集的原始字节统计。近 24 小时图表为全局范围，不受地图筛选影响。",
                )}
              </p>
            </div>

            {topForwards.length === 0 ? (
              <p className="py-3 text-center text-sm text-muted-data">
                {hasOverviewFilter
                  ? t("没有匹配的转发规则")
                  : t("还没有转发流量数据")}
              </p>
            ) : (
              <div className="-my-1.5">
                {topForwards.map((f) => {
                  const total = (f.inFlow ?? 0) + (f.outFlow ?? 0);

                  return (
                    <button
                      key={f.id}
                      className="group block w-full py-1.5 text-left"
                      title={f.name}
                      type="button"
                      onClick={() =>
                        navigate("/forward", { state: { forwardId: f.id } })
                      }
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <span className="min-w-0 truncate font-medium text-foreground">
                          {f.name}
                          {f.tunnelName && (
                            <span className="ml-1.5 text-xs font-normal text-muted-data">
                              {f.tunnelName}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 tabular-nums text-default-700">
                          {formatTraffic(total)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-default-100">
                        <div
                          className="h-full rounded-full bg-foreground/60 transition-colors group-hover:bg-foreground group-focus-visible:bg-foreground"
                          style={{
                            width: `${Math.max(4, (total / topMax) * 100)}%`,
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </OverviewCard>
        </div>
      </div>
    </div>
  );
}
