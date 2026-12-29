import type { GlobeModel, GlobeSelection } from "../globe/model.ts";

import { useCallback } from "react";

import { toggleGlobeSelection } from "../globe/model.ts";

import MapBaseLayer from "./map-base-layer.tsx";
import MapMarkersLayer from "./map-markers-layer.tsx";
import MapRouteBadges from "./map-route-badges.tsx";
import MapRoutesLayer from "./map-routes-layer.tsx";
import MapSidePanel from "./map-side-panel.tsx";
import { MAP_CENTER_LONGITUDE } from "./projection.ts";
import { useMapViewport } from "./use-map-viewport.ts";

import { useI18n } from "@/i18n";

export interface MapViewProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (selection: GlobeSelection | null) => void;
  size?: "compact" | "large";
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
}: MapViewProps) {
  const { t } = useI18n();
  const { transform, reset } = useMapViewport();

  const select = useCallback(
    (next: GlobeSelection) => {
      onSelectionChange(toggleGlobeSelection(selection, next));
    },
    [onSelectionChange, selection],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Escape" && selection) {
      event.preventDefault();
      onSelectionChange(null);
    } else if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      reset();
    }
  };

  return (
    <div className="grid min-w-0 md:grid-cols-[minmax(0,1fr)_17rem]">
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        aria-label={t("太平洋居中的世界地图")}
        className={`relative w-full min-w-0 touch-none select-none overflow-hidden bg-content1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
          size === "large"
            ? "aspect-[1000/480] max-h-[470px] min-h-[260px]"
            : "aspect-[1000/480] max-h-[320px] min-h-[220px]"
        }`}
        data-map-center={MAP_CENTER_LONGITUDE}
        data-testid="network-map"
        role="application"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onKeyDown={handleKeyDown}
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
              model={model}
              selection={selection}
              onSelectionChange={onSelectionChange}
            />
          </svg>
          <MapRouteBadges
            model={model}
            selection={selection}
            onSelectionChange={onSelectionChange}
          />
          <MapMarkersLayer
            model={model}
            selection={selection}
            onSelectionChange={select}
          />
        </div>
        <div className="pointer-events-none absolute bottom-2 left-3 z-10 text-[0.65rem] text-muted-data">
          {t("点击地区圆点或线路筛选")}
        </div>
        <button
          aria-label={t("复位视角")}
          className="absolute right-2 top-2 z-20 inline-flex h-7 items-center gap-1 rounded-md border border-divider bg-content1/90 px-2 text-[0.7rem] text-default-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-default-100"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            reset();
          }}
        >
          ↺ {t("复位")}
        </button>
      </div>
      <MapSidePanel
        model={model}
        selection={selection}
        size={size}
        onSelectionChange={onSelectionChange}
      />
    </div>
  );
}
