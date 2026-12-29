import type {
  GlobeLineMember,
  GlobeLineResultGroup,
  GlobeModel,
  GlobeSelection,
} from "../globe/model.ts";

import { useState } from "react";

import {
  formatGlobeGroupResult,
  formatGlobeLineSummary,
  globeLineSummary,
  globeMemberResultLabel,
  segmentMatchesSelection,
  selectionLabel,
} from "../globe/model.ts";

import {
  MANAGED_REGION_STATUS_LABEL,
  managedRegionStatus,
} from "./map-status.ts";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";
import { countryDisplayName, regionName } from "@/lib/regions";
import { MAX_GLOBE_DETAIL_MEMBERS } from "@/lib/render-limit";
import { formatHostPort } from "@/pages/forward/path-view";

export interface MapSidePanelProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (next: GlobeSelection | null) => void;
  size?: "compact" | "large";
}

function parseSelectValue(value: string): GlobeSelection | null {
  if (!value) return null;
  if (value === "unlocated") return { kind: "unlocated" };
  if (value.startsWith("region:")) {
    const regionCode = value.slice("region:".length);

    return regionCode ? { kind: "region", regionCode } : null;
  }
  if (value.startsWith("marker:")) {
    const [marker, regionCode] = value.slice("marker:".length).split(":");

    if ((marker === "managed" || marker === "external") && regionCode) {
      return { kind: "region", regionCode, marker };
    }

    return null;
  }
  if (value.startsWith("server:")) {
    const serverId = Number(value.slice("server:".length));

    return Number.isFinite(serverId) ? { kind: "server", serverId } : null;
  }
  if (value.startsWith("line:")) {
    const [from, to] = value.slice("line:".length).split(">");

    if (from && to) return { kind: "line", from, to };
  }

  return null;
}

function selectionSelectValue(selection: GlobeSelection | null): string {
  if (!selection) return "";
  if (selection.kind === "unlocated") return "unlocated";
  if (selection.kind === "region") {
    return selection.marker
      ? `marker:${selection.marker}:${selection.regionCode}`
      : `region:${selection.regionCode}`;
  }
  if (selection.kind === "server") return `server:${selection.serverId}`;

  return `line:${selection.from}>${selection.to}`;
}

/**
 * Right-hand panel entry point. #25 keeps the existing selector and detail
 * actions; #26 adds the two collapsible region groups here.
 */
export default function MapSidePanel({
  model,
  selection,
  onSelectionChange,
  size = "compact",
}: MapSidePanelProps) {
  const { t } = useI18n();
  const [managedGroupOpen, setManagedGroupOpen] = useState(true);
  const [externalGroupOpen, setExternalGroupOpen] = useState(true);
  const selectedRegionCode =
    selection?.kind === "region" ? selection.regionCode : undefined;
  const selectedMarker =
    selection?.kind === "region" ? selection.marker : undefined;
  const selectedManagedRegion = selectedRegionCode
    ? model.regions.find((region) => region.regionCode === selectedRegionCode)
    : undefined;
  const selectedExternalRegion = selectedRegionCode
    ? model.externalRegions.find(
        (region) => region.regionCode === selectedRegionCode,
      )
    : undefined;
  const selectedRegionExists = Boolean(
    selectedManagedRegion || selectedExternalRegion,
  );
  const selectedRegionName =
    selectedManagedRegion?.name ??
    selectedExternalRegion?.name ??
    (selectedRegionCode ? regionName(selectedRegionCode) : "");
  const selectedRegionServers = selectedManagedRegion?.servers ?? [];
  const selectedRegionExternalNodes =
    selectedExternalRegion?.externalNodes ??
    selectedManagedRegion?.externalNodes ??
    [];
  const selectedServer =
    selection?.kind === "server"
      ? model.servers.find((server) => server.id === selection.serverId)
      : undefined;
  const selectedRegionOfServer = selectedServer?.regionCode
    ? model.regions.find(
        (region) => region.regionCode === selectedServer.regionCode,
      )
    : undefined;
  const selectedLine =
    selection?.kind === "line"
      ? model.lines.find(
          (line) => line.from === selection.from && line.to === selection.to,
        )
      : undefined;
  const selectedRegionLines =
    selection?.kind === "region"
      ? model.lines.filter((line) =>
          line.members.some((member) =>
            segmentMatchesSelection(member, selection),
          ),
        )
      : [];
  const selectedLineSummary = selectedLine
    ? globeLineSummary(selectedLine)
    : null;
  const selectedLineSummaryText = selectedLineSummary
    ? formatGlobeLineSummary(selectedLineSummary)
    : "";
  const detailGroups: Array<{
    group: GlobeLineResultGroup;
    members: GlobeLineMember[];
  }> = [];
  let remainingDetailMembers = MAX_GLOBE_DETAIL_MEMBERS;

  for (const group of selectedLineSummary?.groups ?? []) {
    if (remainingDetailMembers <= 0) break;
    const members = group.members.slice(0, remainingDetailMembers);

    remainingDetailMembers -= members.length;
    if (members.length > 0) detailGroups.push({ group, members });
  }
  const hiddenDetailMembers = selectedLineSummary
    ? Math.max(
        0,
        selectedLineSummary.memberCount -
          detailGroups.reduce((total, item) => total + item.members.length, 0),
      )
    : 0;

  const memberStatusText = (member: (typeof model.segments)[number]) =>
    globeMemberResultLabel(member);
  const memberTargetAddress = (member: GlobeLineMember) =>
    formatHostPort(
      member.targetIP.trim() || member.targetHost,
      member.targetPort,
    );
  const memberTargetType = (member: GlobeLineMember) =>
    member.targetManaged ? t("受管服务器") : t("外部节点");
  const serverName = (serverId: number) =>
    model.servers.find((server) => server.id === serverId)?.name ??
    `#${serverId}`;

  const serverButton = (server: (typeof model.servers)[number]) => (
    <button
      key={server.id}
      className="flex w-full items-center justify-between gap-2 rounded-lg border border-divider px-2 py-1.5 text-left text-xs transition-colors hover:bg-default-100"
      data-globe-server={server.id}
      type="button"
      onClick={() => onSelectionChange({ kind: "server", serverId: server.id })}
    >
      <span className="min-w-0 truncate font-medium text-foreground">
        {server.name}
      </span>
      <span className="flex shrink-0 items-center gap-1 text-[0.65rem] text-muted-data">
        {server.offline ? (
          <span className="text-danger">{t("离线")}</span>
        ) : null}
        {server.regionCode ? (
          <span>{regionName(server.regionCode)}</span>
        ) : (
          <span>{t("未定位")}</span>
        )}
      </span>
    </button>
  );

  const externalNodeItem = (
    node: (typeof model.externalNodes)[number],
    showSource = false,
  ) => {
    const host = node.host || node.ip || node.id;
    const address = node.ip && node.ip !== host ? `${host} → ${node.ip}` : host;
    const portsText =
      node.ports.length > 0
        ? t("端口 {ports}", { ports: node.ports.join("、") })
        : "";

    return (
      <div
        key={node.id}
        className="rounded-lg border border-divider px-2 py-1.5 text-xs"
        data-globe-external-node={node.id}
        data-testid="globe-external-node"
      >
        <div className="min-w-0 truncate font-medium text-foreground">
          {address}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[0.65rem] text-muted-data">
          <span>{portsText}</span>
          {showSource ? (
            <span>
              {countryDisplayName(node.countryCode, node.countrySource)}
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <aside
      className={`min-w-0 space-y-2 overflow-auto border-t border-divider p-3 text-xs md:border-l md:border-t-0 ${
        size === "large"
          ? "max-h-[300px] md:max-h-[470px]"
          : "max-h-[240px] md:max-h-[320px]"
      }`}
      data-testid="globe-details"
    >
      <label className="block">
        <span className="sr-only">{t("地图选择")}</span>
        <select
          aria-label={t("选择地区或线路")}
          className="h-8 w-full rounded-md border border-input bg-content1 px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          value={selectionSelectValue(selection)}
          onChange={(event) => {
            onSelectionChange(parseSelectValue(event.target.value));
          }}
        >
          <option value="">{t("选择地区或线路")}</option>
          <optgroup label={t("地区")}>
            {model.regions.map((region) => (
              <option
                key={region.regionCode}
                value={`region:${region.regionCode}`}
              >
                {region.name} ({region.nodeCount})
              </option>
            ))}
            {(model.unlocatedServers.length > 0 ||
              model.unlocatedExternalNodes.length > 0) && (
              <option value="unlocated">
                {t("未定位")} (
                {model.unlocatedServers.length +
                  model.unlocatedExternalNodes.length}
                )
              </option>
            )}
          </optgroup>
          <optgroup label={t("服务器")}>
            {model.servers.map((server) => (
              <option key={server.id} value={`server:${server.id}`}>
                {server.name}
                {server.offline ? ` (${t("离线")})` : ""}
              </option>
            ))}
          </optgroup>
          {model.lines.length > 0 && (
            <optgroup label={t("线路")}>
              {model.lines.map((line) => (
                <option key={line.key} value={`line:${line.key}`}>
                  {selectionLabel(model, {
                    kind: "line",
                    from: line.from,
                    to: line.to,
                  })}{" "}
                  ({formatGlobeLineSummary(globeLineSummary(line))} ·{" "}
                  {t("{count} 条规则", { count: line.members.length })})
                </option>
              ))}
            </optgroup>
          )}
          {selection?.kind === "region" && selection.marker && (
            <option
              value={`marker:${selection.marker}:${selection.regionCode}`}
            >
              {regionName(selection.regionCode)} ·{" "}
              {selection.marker === "managed" ? t("服务器") : t("外部节点")}
            </option>
          )}
        </select>
      </label>

      <section
        aria-label={t("地区分组")}
        className="space-y-1"
        data-testid="globe-region-groups"
      >
        <div
          className="rounded-lg border border-divider"
          data-globe-region-group="managed"
          data-testid="globe-region-group-managed"
        >
          <button
            aria-expanded={managedGroupOpen}
            className="flex w-full items-center gap-1 px-2 py-1.5 text-left text-xs font-medium text-foreground"
            data-testid="globe-region-group-toggle-managed"
            type="button"
            onClick={() => setManagedGroupOpen((open) => !open)}
          >
            <span aria-hidden="true">{managedGroupOpen ? "▾" : "▸"}</span>
            <span>{t("服务器地区")}</span>
            <span className="ml-auto tabular-nums text-muted-data">
              {model.regions.length}
            </span>
          </button>
          {managedGroupOpen && (
            <ul className="space-y-0.5 border-t border-divider p-1">
              {model.regions.map((region) => {
                const active =
                  selection?.kind === "region" &&
                  selection.regionCode === region.regionCode &&
                  !selection.marker;

                return (
                  <li key={region.regionCode}>
                    <button
                      aria-pressed={active}
                      className={`flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs transition-colors ${
                        active
                          ? "bg-primary/10 font-medium text-foreground"
                          : "text-default-700 hover:bg-default-100"
                      }`}
                      data-globe-group-region={region.regionCode}
                      data-globe-group-type="managed"
                      data-globe-region-online-count={region.onlineCount}
                      data-globe-region-total-count={region.servers.length}
                      data-testid="globe-region-group-item"
                      type="button"
                      onClick={() =>
                        onSelectionChange({
                          kind: "region",
                          regionCode: region.regionCode,
                        })
                      }
                    >
                      <CountryFlag code={region.regionCode} />
                      <span className="min-w-0 flex-1 truncate">
                        {region.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-data">
                        {t("在线 {online}/{total}", {
                          online: region.onlineCount,
                          total: region.servers.length,
                        })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div
          className="rounded-lg border border-divider"
          data-globe-region-group="external"
          data-testid="globe-region-group-external"
        >
          <button
            aria-expanded={externalGroupOpen}
            className="flex w-full items-center gap-1 px-2 py-1.5 text-left text-xs font-medium text-foreground"
            data-testid="globe-region-group-toggle-external"
            type="button"
            onClick={() => setExternalGroupOpen((open) => !open)}
          >
            <span aria-hidden="true">{externalGroupOpen ? "▾" : "▸"}</span>
            <span>{t("外部节点地区")}</span>
            <span className="ml-auto tabular-nums text-muted-data">
              {model.externalRegions.length}
            </span>
          </button>
          {externalGroupOpen && (
            <ul className="space-y-0.5 border-t border-divider p-1">
              {model.externalRegions.map((region) => {
                const active =
                  selection?.kind === "region" &&
                  selection.regionCode === region.regionCode &&
                  !selection.marker;

                return (
                  <li key={region.regionCode}>
                    <button
                      aria-pressed={active}
                      className={`flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs transition-colors ${
                        active
                          ? "bg-primary/10 font-medium text-foreground"
                          : "text-default-700 hover:bg-default-100"
                      }`}
                      data-globe-external-host-count={region.hostCount}
                      data-globe-group-region={region.regionCode}
                      data-globe-group-type="external"
                      data-testid="globe-region-group-item"
                      type="button"
                      onClick={() =>
                        onSelectionChange({
                          kind: "region",
                          regionCode: region.regionCode,
                        })
                      }
                    >
                      <CountryFlag code={region.regionCode} />
                      <span className="min-w-0 flex-1 truncate">
                        {region.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-data">
                        {t("{count} 个主机", { count: region.hostCount })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {!selection && (
        <p className="text-muted-data">
          {t("点击地区圆点或线路筛选，按 Esc 清除选择。")}
        </p>
      )}

      {selectedRegionExists && selectedRegionCode && (
        <div className="space-y-1.5" data-testid="globe-region-details">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
            <CountryFlag code={selectedRegionCode} />
            <span>{selectedRegionName}</span>
            <span
              className="text-[0.65rem] font-normal text-muted-data"
              data-testid="globe-region-selection-type"
            >
              ·{" "}
              {selectedMarker === "managed"
                ? t("服务器标记")
                : selectedMarker === "external"
                  ? t("外部节点标记")
                  : t("全部关联")}
            </span>
            {selectedManagedRegion && selectedMarker !== "external" && (
              <span
                className="text-[0.65rem] font-normal text-muted-data"
                data-testid="globe-region-status"
              >
                ·{" "}
                {
                  MANAGED_REGION_STATUS_LABEL[
                    managedRegionStatus(selectedManagedRegion)
                  ]
                }
              </span>
            )}
            <span className="font-normal text-muted-data">
              ·{" "}
              {[
                selectedRegionServers.length > 0
                  ? t("{count} 台服务器", {
                      count: selectedRegionServers.length,
                    })
                  : null,
                selectedRegionExternalNodes.length > 0
                  ? t("{count} 个外部节点", {
                      count: selectedRegionExternalNodes.length,
                    })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          {selectedRegionLines.length > 0 && (
            <div className="space-y-1" data-testid="globe-region-lines">
              <div className="text-[0.65rem] text-muted-data">
                {t("相关线路")}
              </div>
              {selectedRegionLines.map((line) => (
                <button
                  key={line.key}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-divider px-2 py-1.5 text-left text-xs transition-colors hover:bg-default-100"
                  data-globe-region-line={line.key}
                  type="button"
                  onClick={() =>
                    onSelectionChange({
                      kind: "line",
                      from: line.from,
                      to: line.to,
                    })
                  }
                >
                  <span className="flex min-w-0 items-center gap-1">
                    <CountryFlag code={line.from} />
                    <span>{regionName(line.from)}</span>
                    <span aria-hidden="true">→</span>
                    <CountryFlag code={line.to} />
                    <span className="truncate">{regionName(line.to)}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-data">
                    {formatGlobeLineSummary(globeLineSummary(line))}
                  </span>
                </button>
              ))}
            </div>
          )}
          {selectedRegionServers.length > 0 && (
            <div className="space-y-1">
              <div className="text-[0.65rem] font-medium text-muted-data">
                {t("服务器")}
              </div>
              {selectedRegionServers.map(serverButton)}
            </div>
          )}
          {selectedRegionExternalNodes.length > 0 && (
            <div className="space-y-1">
              <div className="text-[0.65rem] font-medium text-muted-data">
                {t("外部节点")}
              </div>
              {selectedRegionExternalNodes.map((node) =>
                externalNodeItem(node),
              )}
            </div>
          )}
        </div>
      )}

      {selectedServer && (
        <div className="space-y-1.5" data-testid="globe-server-details">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
            {selectedServer.regionCode ? (
              <CountryFlag code={selectedServer.regionCode} />
            ) : null}
            <span>{selectedServer.name}</span>
            {selectedServer.offline ? (
              <span className="text-danger">{t("离线")}</span>
            ) : null}
          </div>
          <div className="text-muted-data">
            {selectedServer.regionCode
              ? regionName(selectedServer.regionCode)
              : t("未定位")}
          </div>
          {selectedServer.regionCode && (
            <button
              className="rounded-md border border-divider px-2 py-1 text-[0.7rem] text-default-700 transition-colors hover:bg-default-100"
              type="button"
              onClick={() =>
                onSelectionChange({
                  kind: "region",
                  regionCode: selectedServer.regionCode!,
                })
              }
            >
              {t("返回地区")} {selectedRegionOfServer?.name}
            </button>
          )}
        </div>
      )}

      {selectedLine && selectedLineSummary && (
        <div className="space-y-1.5" data-testid="globe-line-details">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
            <CountryFlag code={selectedLine.from} />
            <span>{regionName(selectedLine.from)}</span>
            <span aria-hidden="true">→</span>
            <CountryFlag code={selectedLine.to} />
            <span>{regionName(selectedLine.to)}</span>
            <span className="font-normal text-muted-data">
              · {t("{count} 条规则", { count: selectedLine.members.length })}
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {selectedLine.isLoop && (
              <span className="rounded bg-default-100 px-1.5 py-0.5 text-[0.65rem] text-muted-data">
                {t("同地区")}
              </span>
            )}
            {selectedLine.paused && (
              <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[0.65rem] text-warning">
                {t("暂停")}
              </span>
            )}
            {selectedLine.offline && (
              <span className="rounded bg-danger/10 px-1.5 py-0.5 text-[0.65rem] text-danger">
                {t("离线")}
              </span>
            )}
          </div>
          <div
            className="flex flex-wrap items-center gap-1.5 rounded-md bg-default-50 px-2 py-1"
            data-testid="globe-line-latency-summary"
          >
            <span className="rounded bg-content1 px-1.5 py-0.5 font-medium tabular-nums text-foreground">
              {selectedLineSummaryText}
            </span>
            <span className="text-[0.65rem] text-muted-data">
              {t("{independent} 个独立结果 · {rules} 条规则", {
                independent: selectedLineSummary.independentCount,
                rules: selectedLineSummary.memberCount,
              })}
            </span>
          </div>
          {hiddenDetailMembers > 0 && (
            <p
              className="rounded-md bg-warning/10 px-2 py-1 text-[0.65rem] text-warning"
              data-testid="globe-detail-limit-notice"
            >
              {t(
                "共 {total} 条规则，当前仅展示前 {count} 条，请选择服务器或地区缩小范围。",
                {
                  total: selectedLineSummary.memberCount,
                  count: MAX_GLOBE_DETAIL_MEMBERS,
                },
              )}
            </p>
          )}
          <ul className="space-y-1">
            {detailGroups.map(({ group, members }) => (
              <li
                key={group.probeKey}
                className="rounded-md bg-default-50 px-2 py-1"
                data-globe-line-result={group.probeKey}
                data-globe-result-count={group.members.length}
                data-testid="globe-line-result"
              >
                <div className="flex items-center justify-between gap-2 text-[0.7rem]">
                  <span className="font-medium tabular-nums text-foreground">
                    {formatGlobeGroupResult(group)}
                  </span>
                  <span className="shrink-0 text-[0.65rem] text-muted-data">
                    {t("{count} 条规则", { count: group.members.length })}
                  </span>
                </div>
                <ul className="mt-1 space-y-0.5 border-t border-divider/70 pt-1">
                  {members.map((member) => {
                    const targetAddress = memberTargetAddress(member);

                    return (
                      <li
                        key={member.segmentId}
                        className="rounded-md bg-content1/70 px-1.5 py-1"
                        data-segment-id={member.segmentId}
                        data-testid="globe-line-member"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            aria-label={t("选择服务器 {name} 重新聚合", {
                              name: serverName(member.sourceServerId),
                            })}
                            className="min-w-0 truncate text-left text-[0.68rem] text-default-700 hover:underline"
                            title={`${member.forwardName} · ${serverName(member.sourceServerId)}`}
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelectionChange({
                                kind: "server",
                                serverId: member.sourceServerId,
                              });
                            }}
                          >
                            {member.forwardName}
                          </button>
                          <span className="shrink-0 whitespace-nowrap text-[0.65rem] tabular-nums text-muted-data">
                            {memberStatusText(member)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.62rem] text-muted-data">
                          <span
                            className="rounded bg-default-100 px-1 py-0.5"
                            data-testid="globe-line-member-type"
                          >
                            {memberTargetType(member)}
                          </span>
                          {targetAddress && (
                            <span
                              className="break-all font-mono"
                              data-testid="globe-line-member-target"
                            >
                              {targetAddress}
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      )}

      {selection?.kind === "unlocated" && (
        <div className="space-y-1.5" data-testid="globe-unlocated-details">
          <div className="font-medium text-foreground">
            {t("未定位")} ·{" "}
            {[
              model.unlocatedServers.length > 0
                ? t("{count} 台服务器", {
                    count: model.unlocatedServers.length,
                  })
                : null,
              model.unlocatedExternalNodes.length > 0
                ? t("{count} 个外部节点", {
                    count: model.unlocatedExternalNodes.length,
                  })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {model.unlocatedServers.length > 0 && (
            <div className="space-y-1">
              <div className="text-[0.65rem] font-medium text-muted-data">
                {t("服务器")}
              </div>
              {model.unlocatedServers.map(serverButton)}
            </div>
          )}
          {model.unlocatedExternalNodes.length > 0 && (
            <div className="space-y-1">
              <div className="text-[0.65rem] font-medium text-muted-data">
                {t("外部节点")}
              </div>
              {model.unlocatedExternalNodes.map((node) =>
                externalNodeItem(node, true),
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
