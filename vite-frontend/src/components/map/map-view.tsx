import type { GlobeModel, GlobeSelection } from "../globe/model.ts";

import { useCallback, useEffect, useMemo, useState } from "react";

import { toggleGlobeSelection } from "../globe/model.ts";

import MapBaseLayer from "./map-base-layer.tsx";
import {
  computeMapMarkerLayout,
  pickNearestMarker,
} from "./map-marker-layout.ts";
import MapMarkersLayer from "./map-markers-layer.tsx";
import MapRouteBadges from "./map-route-badges.tsx";
import MapRoutesLayer, { RouteTooltip } from "./map-routes-layer.tsx";
import MapSidePanel from "./map-side-panel.tsx";
import { mapKeyboardAction } from "./map-keyboard.ts";
import { buildMapRoutes } from "./map-route-geometry.ts";
import { isMapRouteVisible, relatedMapMarkerKeys } from "./map-status.ts";
import { MAP_CENTER_LONGITUDE } from "./projection.ts";
import { useMapViewport } from "./use-map-viewport.ts";

import { useI18n } from "@/i18n";

export interface MapViewProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (selection: GlobeSelection | null) => void;
  size?: "compact" | "large";
  showAllRoutes?: boolean;
  onBlankClear?: () => void;
  onReset?: () => void;
}

/**
 * Shared 2D Pacific-centred map shell for all four pages.
 *
 * Independent extension points:
 *  - map-base-layer.tsx       static land / coast / grid / labels
 *  - map-markers-layer.tsx    markers + hover/focus cards (#26)
 *  - map-routes-layer.tsx     SVG routes + map-route-badges.tsx + geometry (#27)
 *  - use-map-viewport.ts      viewport transform / zoom / pan / pinch (#28)
 *  - map-side-panel.tsx       selector / region groups / details (#26)
 */
export default function MapView({
  model,
  selection,
  onSelectionChange,
  size = "compact",
  showAllRoutes = false,
  onBlankClear,
  onReset,
}: MapViewProps) {
  const { t } = useI18n();
  const { view, transform, reset, stageRef, stageHandlers, touchAction } =
    useMapViewport();
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [resetToken, setResetToken] = useState(0);
  const [hoveredRouteKey, setHoveredRouteKey] = useState<string | null>(null);
  const markerLayout = useMemo(() => computeMapMarkerLayout(model), [model]);
  const relatedMarkerKeys = useMemo(
    () => relatedMapMarkerKeys(model, selection),
    [model, selection],
  );
  const visibleLines = useMemo(
    () =>
      model.lines.filter(
        (line) =>
          !line.isLoop && isMapRouteVisible(line, selection, showAllRoutes),
      ),
    [model, selection, showAllRoutes],
  );
  const routeGeometry = useMemo(
    () =>
      visibleLines.length === 0
        ? []
        : buildMapRoutes(model, { lines: visibleLines }),
    [model, visibleLines],
  );

  useEffect(() => {
    setHoveredRouteKey(null);
  }, [selection, showAllRoutes]);
  const hoveredRoute = hoveredRouteKey
    ? routeGeometry.find((route) => route.key === hoveredRouteKey)
    : undefined;
  const hoveredLine = hoveredRoute
    ? model.lines.find((line) => line.key === hoveredRoute.key)
    : undefined;
  const fullReset = useCallback(() => {
    reset();
    setResetToken((value) => value + 1);
    if (onReset) onReset();
  }, [onReset, reset]);
  const blankClear = useCallback(() => {
    if (!selection) return;
    if (onBlankClear) onBlankClear();
    else onSelectionChange(null);
  }, [onBlankClear, onSelectionChange, selection]);

  useEffect(() => {
    const stage = stageRef.current;

    if (!stage) return;
    const measure = () => {
      const rect = stage.getBoundingClientRect();

      setStageSize((previous) =>
        Math.abs(previous.width - rect.width) < 0.5 &&
        Math.abs(previous.height - rect.height) < 0.5
          ? previous
          : { width: rect.width, height: rect.height },
      );
    };

    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);

    observer?.observe(stage);
    window.addEventListener("resize", measure);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [stageRef]);

  const select = useCallback(
    (next: GlobeSelection) => {
      onSelectionChange(toggleGlobeSelection(selection, next));
    },
    [onSelectionChange, selection],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const action = mapKeyboardAction(event.key, selection, event.target, {
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });

    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === "reset") {
      fullReset();
    } else if (action.kind === "select") {
      onSelectionChange(action.selection);
    } else {
      blankClear();
    }
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      aria-label={t("世界地图筛选与详情")}
      className="grid min-w-0 md:grid-cols-[minmax(0,1fr)_17rem]"
      data-map-root="true"
      role="group"
      onKeyDown={handleKeyDown}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */}
      <div
        ref={stageRef}
        aria-label={t("太平洋居中的世界地图")}
        className={`relative w-full min-w-0 select-none overflow-hidden bg-content1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
          size === "large"
            ? "aspect-[1000/480] max-h-[470px] min-h-[260px]"
            : "aspect-[1000/480] max-h-[320px] min-h-[220px]"
        }`}
        data-map-center={MAP_CENTER_LONGITUDE}
        data-map-zoom={view.zoom}
        data-testid="network-map"
        role="application"
        style={{ touchAction }}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        {...stageHandlers}
        onClick={(event) => {
          if (event.defaultPrevented || event.detail === 0) return;
          const target = event.target as Element | null;

          if (
            target?.closest("[data-globe-marker-type]") ||
            target?.closest("[data-globe-route-hit]") ||
            target?.closest("[data-globe-button='line']") ||
            target?.closest("button")
          ) {
            return;
          }
          blankClear();
        }}
        onClickCapture={(event) => {
          stageHandlers.onClickCapture(event);
          if (event.defaultPrevented || event.detail === 0) return;
          const target = event.target as Element | null;

          if (!target?.closest("[data-globe-marker-type]")) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const next = pickNearestMarker(
            { clientX: event.clientX, clientY: event.clientY },
            markerLayout.markers,
            rect,
            view,
          );

          if (!next) return;
          event.preventDefault();
          event.stopPropagation();
          select(next);
        }}
      >
        <div
          className="absolute inset-0 origin-top-left"
          data-map-viewport="true"
          style={{ transform }}
        >
          <svg
            aria-hidden="true"
            className="absolute inset-0 h-full w-full"
            data-map-base="world"
            preserveAspectRatio="none"
            viewBox="0 0 1000 480"
          >
            <MapBaseLayer />
            <MapRoutesLayer
              hoveredKey={hoveredRouteKey}
              model={model}
              routes={routeGeometry}
              selection={selection}
              showAllRoutes={showAllRoutes}
              onHoverKeyChange={setHoveredRouteKey}
              onSelectionChange={onSelectionChange}
            />
          </svg>
          <MapRouteBadges
            layout={markerLayout}
            model={model}
            routes={routeGeometry}
            selection={selection}
            showAllRoutes={showAllRoutes}
            stageSize={stageSize}
            onSelectionChange={onSelectionChange}
          />
          <MapMarkersLayer
            layout={markerLayout}
            model={model}
            relatedMarkerKeys={relatedMarkerKeys}
            resetToken={resetToken}
            selection={selection}
            stageRef={stageRef}
            view={view}
            zoom={view.zoom}
            onSelectionChange={select}
          />
          {hoveredRoute && hoveredLine && (
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-40 h-full w-full overflow-visible"
              data-map-layer="route-tooltip"
              preserveAspectRatio="none"
              viewBox="0 0 1000 480"
            >
              <RouteTooltip
                line={hoveredLine}
                route={hoveredRoute}
                selection={selection}
              />
            </svg>
          )}
        </div>
        <div className="pointer-events-none absolute bottom-2 left-3 z-10 text-[0.65rem] text-muted-data">
          {t("点击地区圆点或线路筛选")}
        </div>
        <button
          aria-label={t("复位视角")}
          className="absolute right-2 top-2 z-20 inline-flex h-7 items-center gap-1 rounded-md border border-divider bg-content1/90 px-2 text-[0.7rem] text-default-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-default-100"
          data-testid="globe-map-reset"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            fullReset();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          ↺ {t("复位")}
        </button>
      </div>
      <MapSidePanel
        model={model}
        selection={selection}
        showAllRoutes={showAllRoutes}
        size={size}
        onSelectionChange={onSelectionChange}
      />
    </div>
  );
}
