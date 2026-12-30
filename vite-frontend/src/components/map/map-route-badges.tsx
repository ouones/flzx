import type { GlobeModel, GlobeSelection } from "../globe/model.ts";
import type { MapMarkerLayout } from "./map-marker-layout.ts";
import type { MapRouteGeometry } from "./map-route-geometry.ts";
import type { MapPoint } from "./projection.ts";

import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { formatGlobeLineSummary, sameGlobeSelection } from "../globe/model.ts";

import {
  layoutMapRouteBadges,
  routeBadgeLeaders,
} from "./map-route-badge-layout.ts";
import {
  formatMapRouteBadge,
  isMapRouteVisible,
  MAP_ROUTE_STATUS_COLOR,
  MAP_ROUTE_STATUS_LABEL,
  mapLinePresentation,
} from "./map-status.ts";
import { MAP_HEIGHT, MAP_WIDTH, pointToPercent } from "./projection.ts";

import { useI18n } from "@/i18n";
import { regionName } from "@/lib/regions";

export interface MapRouteBadgesProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (next: GlobeSelection | null) => void;
  showAllRoutes?: boolean;
  layout: MapMarkerLayout;
  routes: MapRouteGeometry[];
  stageSize: { width: number; height: number };
}

function estimateBadgePixels(text: string): { width: number; height: number } {
  let width = 16;

  for (const char of text) {
    width += /[\u3000-\u9fff\uff00-\uffef]/.test(char) ? 10 : 6;
  }

  return { width: Math.min(220, Math.max(46, width)), height: 22 };
}

/**
 * DOM route badges over the SVG route layer (kept in its own file so #27's
 * status/aggregation work and #25 selection entry stay easy to evolve).
 */
function MapRouteBadges({
  model,
  selection,
  onSelectionChange,
  showAllRoutes = false,
  layout,
  routes,
  stageSize,
}: MapRouteBadgesProps) {
  const { t } = useI18n();
  const linesByKey = useMemo(
    () => new Map(model.lines.map((line) => [line.key, line])),
    [model.lines],
  );
  const visibleRoutes = useMemo(
    () =>
      routes.filter((route) => {
        const line = linesByKey.get(route.key);

        return Boolean(
          line &&
            !line.isLoop &&
            isMapRouteVisible(line, selection, showAllRoutes),
        );
      }),
    [routes, linesByKey, selection, showAllRoutes],
  );
  const entries = useMemo(
    () =>
      visibleRoutes.flatMap((route) => {
        const line = linesByKey.get(route.key);

        if (!line || !route.mid) return [];
        const fromName = regionName(line.from);
        const toName = regionName(line.to);
        const presentation = mapLinePresentation(line, selection);
        const { pressed, active, next, summary, status, members } =
          presentation;
        const summaryText = formatGlobeLineSummary(summary);
        const badgeText = formatMapRouteBadge(summary);
        const statusLabel = MAP_ROUTE_STATUS_LABEL[status];
        const forwardNames = Array.from(
          new Set(
            members.map((member) => member.forwardName.trim()).filter(Boolean),
          ),
        );

        return [
          {
            route,
            line,
            fromName,
            toName,
            pressed,
            summary,
            summaryText,
            badgeText,
            status,
            statusLabel,
            forwardNames,
            active,
            next,
          },
        ];
      }),
    [visibleRoutes, linesByKey, selection],
  );
  const badgeRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const [positions, setPositions] = useState<Record<string, MapPoint>>({});
  const badgeAnchors = useMemo(
    () =>
      entries.flatMap((entry) =>
        entry.route.mid
          ? [{ key: entry.route.key, point: entry.route.mid }]
          : [],
      ),
    [entries],
  );
  const badgeLeaders = useMemo(
    () => routeBadgeLeaders(badgeAnchors, positions),
    [badgeAnchors, positions],
  );
  const entriesByKey = useMemo(
    () => new Map(entries.map((entry) => [entry.route.key, entry])),
    [entries],
  );

  useLayoutEffect(() => {
    const width = stageSize.width || 900;
    const height = stageSize.height || 430;
    const seeds = entries.map((entry) => {
      const node = badgeRefs.current.get(entry.route.key);
      const labelText = `${entry.statusLabel} · ${entry.badgeText}`;
      const fallback = estimateBadgePixels(labelText);
      const pxWidth = node?.offsetWidth || fallback.width;
      const pxHeight = node?.offsetHeight || fallback.height;

      return {
        key: entry.route.key,
        point: entry.route.mid as MapPoint,
        width: (pxWidth / width) * MAP_WIDTH,
        height: (pxHeight / height) * MAP_HEIGHT,
      };
    });
    const next = layoutMapRouteBadges(seeds, {
      markers: layout.markers.map((marker) => marker.point),
      markerRadius: 17,
      gap: 4,
      marginX: 8,
      marginY: 8,
    });

    setPositions((previous) => {
      const keys = Object.keys(next);
      const same =
        keys.length === Object.keys(previous).length &&
        keys.every(
          (key) =>
            previous[key] &&
            Math.abs(previous[key].x - next[key].x) < 0.05 &&
            Math.abs(previous[key].y - next[key].y) < 0.05,
        );

      return same ? previous : next;
    });
  }, [entries, layout, stageSize]);

  useEffect(() => {
    badgeRefs.current.clear();
  }, [visibleRoutes]);

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {badgeLeaders.length > 0 && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          data-map-badge-leaders="true"
          preserveAspectRatio="none"
          viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        >
          {badgeLeaders.map((leader) => {
            const entry = entriesByKey.get(leader.key);

            if (!entry) return null;
            const color = MAP_ROUTE_STATUS_COLOR[entry.status];

            return (
              <g
                key={leader.key}
                data-globe-badge-leader={leader.key}
                opacity={entry.active ? 0.75 : 0.25}
              >
                <line
                  data-globe-badge-leader-line="true"
                  stroke={color}
                  strokeDasharray="2.5 2.5"
                  strokeLinecap="round"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  x1={leader.point.x}
                  x2={leader.anchor.x}
                  y1={leader.point.y}
                  y2={leader.anchor.y}
                />
                <circle
                  cx={leader.anchor.x}
                  cy={leader.anchor.y}
                  data-globe-badge-leader-anchor="true"
                  fill={color}
                  r={2.1}
                />
              </g>
            );
          })}
        </svg>
      )}
      {entries.map((entry) => {
        const { route, line, fromName, toName, pressed, summary } = entry;
        const position = pointToPercent(
          positions[route.key] ?? (route.mid as MapPoint),
        );

        return (
          <button
            key={line.key}
            ref={(node) => {
              if (node) badgeRefs.current.set(route.key, node);
              else badgeRefs.current.delete(route.key);
            }}
            aria-label={t(
              "选择线路 {from} 到 {to}，{summary}，{status}，{count} 条规则，{results} 个独立结果{paused}{offline}",
              {
                from: fromName,
                to: toName,
                summary: entry.badgeText,
                status: t(entry.statusLabel),
                count: summary.memberCount,
                results: summary.independentCount,
                paused: line.paused ? `，${t("暂停")}` : "",
                offline: line.offline ? `，${t("离线")}` : "",
              },
            )}
            aria-pressed={pressed}
            className={`pointer-events-auto absolute inline-flex h-5 max-w-[13rem] touch-manipulation -translate-x-1/2 -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-md border px-1.5 text-[0.6rem] tabular-nums shadow-sm transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              pressed
                ? "border-primary bg-primary/15 font-medium text-foreground"
                : "border-divider bg-content1/90 text-default-700"
            } ${entry.active ? "opacity-100" : "opacity-35"}`}
            data-globe-badge-x={position.left}
            data-globe-badge-y={position.top}
            data-globe-button="line"
            data-globe-line={line.key}
            data-globe-line-latency={entry.summaryText}
            data-globe-line-results={summary.independentCount}
            data-globe-line-rules={summary.memberCount}
            data-globe-line-status={entry.status}
            style={position}
            title={`${fromName} → ${toName} · ${t(entry.statusLabel)} · ${entry.badgeText}${
              entry.forwardNames.length > 0
                ? ` · ${Array.from(new Set(entry.forwardNames)).slice(0, 6).join("、")}`
                : ""
            }`}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onSelectionChange(
                sameGlobeSelection(selection, entry.next) ? null : entry.next,
              );
            }}
          >
            <span
              className="shrink-0 font-medium"
              data-globe-line-status-text={entry.status}
            >
              {t(entry.statusLabel)}
            </span>
            <span className="truncate">{entry.badgeText}</span>
          </button>
        );
      })}
    </div>
  );
}

export default memo(MapRouteBadges);
