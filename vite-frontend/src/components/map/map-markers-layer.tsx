import type { GlobeModel, GlobeSelection } from "../globe/model.ts";

import { useState } from "react";

import {
  MANAGED_REGION_STATUS_LABEL,
  MANAGED_REGION_STATUS_TONE,
  managedRegionStatus,
} from "./map-status.ts";
import { pointToPercent, projectRegionCode } from "./projection.ts";

import { useI18n } from "@/i18n";

export interface MapMarkersLayerProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  zoom?: number;
  onSelectionChange: (next: GlobeSelection) => void;
}

/**
 * Marker overlay entry point. #25 renders one ripple dot per managed-server
 * region plus legacy display-only external landing dots; #26 replaces this
 * layer with managed dots + external diamonds, hover/focus cards and dense
 * marker avoidance while keeping the same selection contract.
 */
export default function MapMarkersLayer({
  model,
  selection,
  zoom = 1,
  onSelectionChange,
}: MapMarkersLayerProps) {
  const { t } = useI18n();
  const [hoveredRegionCode, setHoveredRegionCode] = useState<string | null>(
    null,
  );
  const hoveredRegion = hoveredRegionCode
    ? model.regions.find((region) => region.regionCode === hoveredRegionCode)
    : undefined;
  const hoveredPoint = hoveredRegion
    ? projectRegionCode(hoveredRegion.regionCode)
    : null;
  const hasAnyLocation =
    model.regions.length > 0 || model.externalLandingRegions.length > 0;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30"
      data-map-layer="markers"
    >
      {model.regions.map((region) => {
        const point = projectRegionCode(region.regionCode);

        if (!point) return null;
        const status = managedRegionStatus(region);
        const statusLabel = MANAGED_REGION_STATUS_LABEL[status];
        const tone = MANAGED_REGION_STATUS_TONE[status];
        const pressed =
          selection?.kind === "region" &&
          selection.regionCode === region.regionCode;
        const next = { kind: "region" as const, regionCode: region.regionCode };
        const position = pointToPercent(point);

        return (
          <button
            key={region.regionCode}
            aria-label={t("选择地区 {name}，{count} 台服务器，{status}", {
              name: region.name,
              count: region.servers.length,
              status: statusLabel,
            })}
            aria-pressed={pressed}
            className="group pointer-events-auto absolute flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-content1 md:h-8 md:w-8"
            data-globe-button="region"
            data-globe-marker-status={status}
            data-globe-region={region.regionCode}
            style={{
              ...position,
              transform: `translate(-50%, -50%) scale(${1 / zoom})`,
            }}
            type="button"
            onBlur={() =>
              setHoveredRegionCode((current) =>
                current === region.regionCode ? null : current,
              )
            }
            onClick={(event) => {
              event.stopPropagation();
              onSelectionChange(next);
            }}
            onFocus={() => setHoveredRegionCode(region.regionCode)}
            onMouseEnter={() => setHoveredRegionCode(region.regionCode)}
            onMouseLeave={() =>
              setHoveredRegionCode((current) =>
                current === region.regionCode ? null : current,
              )
            }
          >
            <span
              aria-hidden="true"
              className="map-ripple-ring pointer-events-none absolute inset-0 rounded-full"
              data-globe-marker-ring="true"
              style={{ backgroundColor: tone }}
            />
            <span
              aria-hidden="true"
              className="map-ripple-ring pointer-events-none absolute inset-0 rounded-full"
              data-globe-marker-ring="true"
              style={{ animationDelay: "1.2s", backgroundColor: tone }}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none relative block h-3 w-3 rounded-full ring-2 ring-content1 transition-shadow"
              data-globe-marker-dot="true"
              style={{
                backgroundColor: tone,
                boxShadow: pressed
                  ? "0 0 0 3px var(--content1), 0 0 0 5px var(--primary)"
                  : undefined,
              }}
            />
          </button>
        );
      })}

      {model.externalLandingRegions.map((regionCode) => {
        const point = projectRegionCode(regionCode);

        if (!point) return null;
        const hasManagedMarker = model.regions.some(
          (region) => region.regionCode === regionCode,
        );
        const placed = hasManagedMarker
          ? { x: point.x + 28, y: point.y - 20 }
          : point;

        return (
          <span
            key={regionCode}
            aria-hidden="true"
            className="pointer-events-none absolute block h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-warning ring-[3px] ring-warning/20"
            data-globe-external-dot={regionCode}
            data-testid="globe-external-dot"
            style={pointToPercent(placed)}
          />
        );
      })}

      {hoveredRegion && hoveredPoint && (
        <div
          className="pointer-events-none absolute z-30 whitespace-nowrap rounded-md border border-divider bg-content1 px-1.5 py-0.5 text-[0.65rem] text-foreground shadow-sm"
          data-testid="globe-region-tooltip"
          style={{
            left: `${Math.min(94, Math.max(6, (hoveredPoint.x / 1000) * 100))}%`,
            top: `${Math.min(96, Math.max(4, (hoveredPoint.y / 480) * 100))}%`,
            transform: "translate(-50%, calc(-100% - 14px))",
          }}
        >
          {hoveredRegion.name} ·{" "}
          {MANAGED_REGION_STATUS_LABEL[managedRegionStatus(hoveredRegion)]}
        </div>
      )}

      {!hasAnyLocation && (
        <div
          className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-muted-data"
          data-testid="globe-empty-state"
        >
          {t("暂无可定位节点，可在下方列表中使用当前页面。")}
        </div>
      )}
    </div>
  );
}
