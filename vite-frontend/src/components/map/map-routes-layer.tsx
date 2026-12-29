import type { GlobeLine, GlobeModel, GlobeSelection } from "../globe/model.ts";
import type { MapRouteGeometry } from "./map-route-geometry.ts";
import type { MapMarkerLayout } from "./map-marker-layout.ts";

import { useEffect, useMemo, useState } from "react";

import {
  formatGlobeLineSummary,
  globeLineSummary,
  sameGlobeSelection,
  segmentMatchesSelection,
} from "../globe/model.ts";

import { buildMapRoutes, polylinePath } from "./map-route-geometry.ts";
import {
  isMapRouteVisible,
  MAP_ROUTE_STATUS_COLOR,
  MAP_ROUTE_STATUS_DASH,
  MAP_ROUTE_STATUS_LABEL,
  mapRouteStatus,
  mapRouteVisibleMembers,
} from "./map-status.ts";

import { useI18n } from "@/i18n";
import { regionName } from "@/lib/regions";

export interface MapRoutesLayerProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (next: GlobeSelection | null) => void;
  showAllRoutes?: boolean;
  layout?: MapMarkerLayout;
  routes?: MapRouteGeometry[];
}

function lineState(
  line: GlobeLine,
  selection: GlobeSelection | null,
  onSelectionChange: MapRoutesLayerProps["onSelectionChange"],
) {
  const selected =
    selection?.kind === "line" &&
    selection.from === line.from &&
    selection.to === line.to;
  const active =
    !selection ||
    selected ||
    (selection.kind !== "line" &&
      line.members.some((member) =>
        segmentMatchesSelection(member, selection),
      ));

  const parent = selection && selection.kind !== "line" ? selection : undefined;
  const next = {
    kind: "line" as const,
    from: line.from,
    to: line.to,
    ...(parent ? { parent } : {}),
  };

  return {
    selected,
    active,
    select: () => {
      onSelectionChange(sameGlobeSelection(selection, next) ? null : next);
    },
  };
}

function forwardNamesForLine(
  line: GlobeLine,
  selection: GlobeSelection | null,
): string[] {
  return Array.from(
    new Set(
      mapRouteVisibleMembers(line, selection)
        .map((member) => member.forwardName.trim())
        .filter(Boolean),
    ),
  );
}

function RouteTooltip({
  line,
  route,
  selection,
}: {
  line: GlobeLine;
  route: MapRouteGeometry;
  selection: GlobeSelection | null;
}) {
  const { t } = useI18n();

  if (!route.mid) return null;
  const status = mapRouteStatus(mapRouteVisibleMembers(line, selection));
  const statusLabel = MAP_ROUTE_STATUS_LABEL[status];
  const summaryText = formatGlobeLineSummary(globeLineSummary(line, selection));
  const names = forwardNamesForLine(line, selection);
  const shownNames = names.slice(0, 6);
  const namesText =
    shownNames.join("、") +
    (names.length > shownNames.length ? ` 等 ${names.length} 条` : "");
  const x = Math.min(690, Math.max(12, route.mid.x + 12));
  const y = Math.min(410, Math.max(16, route.mid.y - 34));
  const title = `${regionName(line.from)} → ${regionName(line.to)}`;

  return (
    <g
      className="pointer-events-none"
      data-globe-route-tooltip={line.key}
      data-testid="globe-route-tooltip"
      transform={`translate(${x} ${y})`}
    >
      <rect
        fill="var(--content1)"
        height={namesText ? 62 : 46}
        opacity={0.97}
        rx={6}
        stroke="var(--divider)"
        width={300}
      />
      <text
        fill="var(--foreground)"
        fontSize={11}
        fontWeight={600}
        x={9}
        y={17}
      >
        {title}
      </text>
      <text fill="var(--foreground)" fontSize={10} x={9} y={33}>
        {`${t(statusLabel)} · ${summaryText}`}
      </text>
      {namesText && (
        <text fill="var(--muted-data)" fontSize={10} x={9} y={49}>
          {`${t("转发")}：${namesText}`}
        </text>
      )}
    </g>
  );
}

/** SVG route layer entry point (#27 arcs/arrows/status styling). */
export default function MapRoutesLayer({
  model,
  selection,
  onSelectionChange,
  showAllRoutes = false,
  layout,
  routes: sharedRoutes,
}: MapRoutesLayerProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const routes = useMemo(
    () =>
      sharedRoutes ??
      buildMapRoutes(model, {
        layout,
        routeMembers: (line) => mapRouteVisibleMembers(line, selection),
      }),
    [sharedRoutes, model, layout, selection],
  );
  const linesByKey = useMemo(
    () => new Map(model.lines.map((line) => [line.key, line])),
    [model.lines],
  );

  useEffect(() => {
    setHoveredKey(null);
  }, [selection, showAllRoutes]);

  const visibleRoutes = routes.filter((route) => {
    const line = linesByKey.get(route.key);

    return Boolean(line && isMapRouteVisible(line, selection, showAllRoutes));
  });
  const hoveredRoute = visibleRoutes.find((route) => route.key === hoveredKey);
  const hoveredLine = hoveredRoute
    ? linesByKey.get(hoveredRoute.key)
    : undefined;

  return (
    <g data-map-layer="routes">
      {visibleRoutes.map((route) => {
        const line = linesByKey.get(route.key);

        if (!line) return null;
        const path = polylinePath(route.polylines);

        if (!path) return null;
        const { selected, active, select } = lineState(
          line,
          selection,
          onSelectionChange,
        );
        const status = mapRouteStatus(mapRouteVisibleMembers(line, selection));
        const stroke = MAP_ROUTE_STATUS_COLOR[status];
        const dash = MAP_ROUTE_STATUS_DASH[status];
        const opacity = selected ? 1 : active ? 0.8 : 0.22;

        return (
          <g
            key={route.key}
            data-globe-route={route.key}
            data-globe-route-status={status}
          >
            <path
              className="map-route-line"
              d={path}
              fill="none"
              opacity={selected ? 0.18 : 0}
              pointerEvents="none"
              stroke={stroke}
              strokeLinecap="round"
              strokeWidth={selected ? 7 : 0}
            />
            <path
              className="map-route-line"
              d={path}
              data-globe-route-path={route.key}
              data-globe-route-status={status}
              fill="none"
              opacity={opacity}
              pointerEvents="none"
              stroke={stroke}
              strokeDasharray={dash}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={selected ? 2.6 : 1.7}
            />
            {route.arrows.map((arrow, index) => (
              <polygon
                key={index}
                className="map-route-arrow"
                data-globe-route-arrow={route.key}
                data-globe-route-arrow-angle={arrow.angle.toFixed(1)}
                fill={stroke}
                opacity={opacity}
                pointerEvents="none"
                points="6,0 -4,3.5 -4,-3.5"
                transform={`translate(${arrow.x.toFixed(1)} ${arrow.y.toFixed(1)}) rotate(${arrow.angle.toFixed(1)})`}
              />
            ))}
            <path
              className="map-route-line"
              d={path}
              data-globe-route-hit={route.key}
              fill="none"
              pointerEvents="stroke"
              stroke="transparent"
              strokeWidth={16}
              style={{ cursor: "pointer" }}
              onClick={(event) => {
                event.stopPropagation();
                select();
              }}
              onMouseLeave={() =>
                setHoveredKey((current) =>
                  current === route.key ? null : current,
                )
              }
              onMouseMove={() => setHoveredKey(route.key)}
            />
          </g>
        );
      })}
      {hoveredRoute && hoveredLine && (
        <RouteTooltip
          line={hoveredLine}
          route={hoveredRoute}
          selection={selection}
        />
      )}
    </g>
  );
}
