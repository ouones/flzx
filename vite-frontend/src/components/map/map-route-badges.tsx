import type { GlobeModel, GlobeSelection } from "../globe/model.ts";
import type { MapMarkerLayout } from "./map-marker-layout.ts";

import { useMemo } from "react";

import {
  formatGlobeLineSummary,
  globeLineSummary,
  sameGlobeSelection,
  segmentMatchesSelection,
} from "../globe/model.ts";

import { buildMapRoutes } from "./map-route-geometry.ts";
import {
  isMapRouteVisible,
  MAP_ROUTE_STATUS_LABEL,
  mapRouteStatus,
  mapRouteVisibleMembers,
} from "./map-status.ts";
import { pointToPercent } from "./projection.ts";

import { useI18n } from "@/i18n";
import { regionName } from "@/lib/regions";

export interface MapRouteBadgesProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (next: GlobeSelection | null) => void;
  showAllRoutes?: boolean;
  layout?: MapMarkerLayout;
}

/**
 * DOM route badges over the SVG route layer (kept in its own file so #27's
 * status/aggregation work and #25 selection entry stay easy to evolve).
 */
export default function MapRouteBadges({
  model,
  selection,
  onSelectionChange,
  showAllRoutes = false,
  layout,
}: MapRouteBadgesProps) {
  const { t } = useI18n();
  const routes = useMemo(
    () =>
      new Map(
        buildMapRoutes(model, {
          layout,
          routeMembers: (line) => mapRouteVisibleMembers(line, selection),
        }).map((route) => [route.key, route]),
      ),
    [model, layout, selection],
  );

  return (
    <div className="pointer-events-none absolute inset-0 z-20 hidden md:block">
      {model.lines
        .filter(
          (line) =>
            !line.isLoop && isMapRouteVisible(line, selection, showAllRoutes),
        )
        .map((line) => {
          const route = routes.get(line.key);

          if (!route?.mid) return null;
          const fromName = regionName(line.from);
          const toName = regionName(line.to);
          const pressed =
            selection?.kind === "line" &&
            selection.from === line.from &&
            selection.to === line.to;
          const summary = globeLineSummary(line, selection);
          const summaryText = formatGlobeLineSummary(summary);
          const status = mapRouteStatus(
            mapRouteVisibleMembers(line, selection),
          );
          const statusLabel = MAP_ROUTE_STATUS_LABEL[status];
          const forwardNames = mapRouteVisibleMembers(line, selection)
            .map((member) => member.forwardName.trim())
            .filter(Boolean);
          const active =
            !selection ||
            pressed ||
            (selection.kind !== "line" &&
              line.members.some((member) =>
                segmentMatchesSelection(member, selection),
              ));
          const position = pointToPercent(route.mid);
          const parent =
            selection && selection.kind !== "line" ? selection : undefined;
          const next = {
            kind: "line" as const,
            from: line.from,
            to: line.to,
            ...(parent ? { parent } : {}),
          };

          return (
            <button
              key={line.key}
              aria-label={t(
                "选择线路 {from} 到 {to}，{summary}，{status}，{count} 条规则{paused}{offline}",
                {
                  from: fromName,
                  to: toName,
                  summary: summaryText,
                  status: t(statusLabel),
                  count: summary.memberCount,
                  paused: line.paused ? `，${t("暂停")}` : "",
                  offline: line.offline ? `，${t("离线")}` : "",
                },
              )}
              aria-pressed={pressed}
              className={`pointer-events-auto absolute inline-flex h-5 max-w-[9rem] -translate-x-1/2 -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-md border px-1.5 text-[0.6rem] tabular-nums shadow-sm transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                pressed
                  ? "border-primary bg-primary/15 font-medium text-foreground"
                  : "border-divider bg-content1/90 text-default-700"
              } ${active ? "opacity-100" : "opacity-35"}`}
              data-globe-button="line"
              data-globe-line={line.key}
              data-globe-line-latency={summaryText}
              data-globe-line-results={summary.independentCount}
              data-globe-line-rules={summary.memberCount}
              data-globe-line-status={status}
              style={position}
              title={`${fromName} → ${toName} · ${t(statusLabel)}${
                forwardNames.length > 0
                  ? ` · ${Array.from(new Set(forwardNames)).slice(0, 6).join("、")}`
                  : ""
              }`}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelectionChange(
                  sameGlobeSelection(selection, next) ? null : next,
                );
              }}
            >
              <span className="truncate">{summaryText}</span>
            </button>
          );
        })}
    </div>
  );
}
