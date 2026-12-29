import type {
  GlobeLine,
  GlobeModel,
  GlobeSelection,
} from "../globe/model.ts";

import { useMemo } from "react";

import { sameGlobeSelection, segmentMatchesSelection } from "../globe/model.ts";

import { buildMapRoutes, polylinePath } from "./map-route-geometry.ts";

export interface MapRoutesLayerProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (next: GlobeSelection | null) => void;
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

  return {
    selected,
    active,
    select: () => {
      const next = { kind: "line" as const, from: line.from, to: line.to };

      onSelectionChange(sameGlobeSelection(selection, next) ? null : next);
    },
  };
}

/** SVG route layer entry point (#27 extends arcs/arrows/status styling here). */
export default function MapRoutesLayer({
  model,
  selection,
  onSelectionChange,
}: MapRoutesLayerProps) {
  const routes = useMemo(() => buildMapRoutes(model), [model]);
  const linesByKey = useMemo(
    () => new Map(model.lines.map((line) => [line.key, line])),
    [model.lines],
  );

  return (
    <g data-map-layer="routes">
      {routes.map((route) => {
        const line = linesByKey.get(route.key);

        if (!line) return null;
        const path = polylinePath(route.polylines);

        if (!path) return null;
        const { selected, active, select } = lineState(
          line,
          selection,
          onSelectionChange,
        );
        const stroke = line.paused
          ? "var(--warning)"
          : selected
            ? "var(--primary)"
            : "var(--map-route)";

        return (
          <g key={route.key} data-globe-route={route.key}>
            <path
              className="map-route-line"
              d={path}
              fill="none"
              opacity={selected ? 0.18 : 0}
              stroke={selected ? "var(--primary)" : "transparent"}
              strokeLinecap="round"
              strokeWidth={selected ? 7 : 0}
            />
            <path
              className="map-route-line"
              d={path}
              data-globe-route-path={route.key}
              fill="none"
              opacity={selected ? 1 : active ? 0.8 : 0.22}
              stroke={stroke}
              strokeDasharray={line.paused ? "6 4" : undefined}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={selected ? 2.6 : 1.7}
            />
            <path
              className="map-route-line"
              d={path}
              fill="none"
              stroke="transparent"
              strokeWidth={16}
              style={{ cursor: "pointer", pointerEvents: "stroke" }}
              onClick={(event) => {
                event.stopPropagation();
                select();
              }}
            />
          </g>
        );
      })}
    </g>
  );
}
