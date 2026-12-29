import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import type {
  GlobeExternalRegionNode,
  GlobeModel,
  GlobeRegionNode,
  GlobeSelection,
} from "../globe/model.ts";
import type { MapPoint } from "./projection.ts";
import type { MapMarker, MapMarkerLayout } from "./map-marker-layout.ts";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  MANAGED_REGION_STATUS_LABEL,
  MANAGED_REGION_STATUS_TONE,
  managedRegionStatus,
  managedServerStatusLabel,
} from "./map-status.ts";
import {
  computeMapMarkerLayout,
  mapMarkerSelection,
} from "./map-marker-layout.ts";
import { pointToPercent } from "./projection.ts";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";

export type { MapMarker, MapMarkerType } from "./map-marker-layout.ts";
export {
  computeMapMarkerLayout,
  mapMarkerSelection,
  markerKey,
  markerPoint,
} from "./map-marker-layout.ts";

export interface MapMarkersLayerProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  zoom?: number;
  layout?: MapMarkerLayout;
  relatedMarkerKeys?: Set<string> | null;
  onSelectionChange: (next: GlobeSelection) => void;
}

function cardPlacement(point: MapPoint): CSSProperties {
  const style: CSSProperties = {};
  const vertical = point.y < 150 ? "below" : "above";
  const horizontal =
    point.x < 300 ? "left" : point.x > 700 ? "right" : "center";

  if (vertical === "above") style.bottom = "16px";
  else style.top = "16px";

  if (horizontal === "left") {
    style.left = "-12px";
  } else if (horizontal === "right") {
    style.right = "-12px";
  } else {
    style.left = "0";
    style.transform = "translateX(-50%)";
  }

  return style;
}

function markerIsPressed(
  selection: GlobeSelection | null,
  marker: Pick<MapMarker, "type" | "regionCode">,
): boolean {
  if (selection?.kind !== "region") return false;
  if (selection.regionCode !== marker.regionCode) return false;

  return selection.marker ? selection.marker === marker.type : true;
}

/**
 * Marker overlay entry point: one ripple dot per managed-server region and one
 * amber diamond per external-node region. Hit targets and preview cards share
 * actual positions exposed by map-marker-layout.ts.
 */
export default function MapMarkersLayer({
  model,
  selection,
  zoom = 1,
  layout: sharedLayout,
  relatedMarkerKeys = null,
  onSelectionChange,
}: MapMarkersLayerProps) {
  const { t } = useI18n();
  const computedLayout = useMemo(() => computeMapMarkerLayout(model), [model]);
  const layout = sharedLayout ?? computedLayout;
  const managedRegions = useMemo(
    () => new Map(model.regions.map((region) => [region.regionCode, region])),
    [model.regions],
  );
  const externalRegions = useMemo(
    () =>
      new Map(
        model.externalRegions.map((region) => [region.regionCode, region]),
      ),
    [model.externalRegions],
  );
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const closeTimer = useRef<number | null>(null);
  const touchAt = useRef(0);

  const clearCloseTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const openPreview = (key: string) => {
    clearCloseTimer();
    setPreviewKey(key);
  };
  const touchRecently = () => performance.now() - touchAt.current < 700;
  const openPreviewFromHover = (key: string) => {
    if (!touchRecently()) openPreview(key);
  };
  const scheduleClose = (key: string) => {
    clearCloseTimer();
    closeTimer.current = window.setTimeout(() => {
      setPreviewKey((current) => (current === key ? null : current));
      closeTimer.current = null;
    }, 160);
  };
  const handleMarkerPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === "mouse") return;
    touchAt.current = performance.now();
    clearCloseTimer();
    setPreviewKey(null);
  };

  useEffect(() => () => clearCloseTimer(), []);

  const renderManagedCard = (region: GlobeRegionNode, point: MapPoint) => {
    const status = managedRegionStatus(region);

    return (
      <div
        className="pointer-events-auto absolute z-50 max-h-40 w-56 overflow-y-auto overscroll-contain rounded-lg border border-divider bg-content1 p-2 text-xs text-foreground shadow-lg"
        data-globe-card-region={region.regionCode}
        data-globe-card-type="managed"
        data-testid="globe-region-tooltip"
        style={{ ...cardPlacement(point) }}
      >
        <div className="flex items-center gap-1.5 font-medium">
          <CountryFlag code={region.regionCode} />
          <span>{region.name}</span>
        </div>
        <div
          className="mt-1 text-[0.65rem] text-muted-data"
          data-testid="globe-card-summary"
        >
          {t("{count} 台服务器", { count: region.servers.length })} ·{" "}
          {MANAGED_REGION_STATUS_LABEL[status]}
        </div>
        <ul className="mt-1 space-y-0.5">
          {region.servers.map((server) => (
            <li
              key={server.id}
              className="flex items-center justify-between gap-2"
              data-globe-card-server={server.name}
              data-testid="globe-card-server"
            >
              <span className="min-w-0 truncate">{server.name}</span>
              <span
                className={`shrink-0 text-[0.65rem] ${
                  server.offline ? "text-danger" : "text-success"
                }`}
                data-globe-card-server-status={
                  server.offline ? "offline" : "online"
                }
              >
                {t(managedServerStatusLabel(server))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const renderExternalCard = (
    region: GlobeExternalRegionNode,
    point: MapPoint,
  ) => (
    <div
      className="pointer-events-auto absolute z-50 max-h-40 w-56 overflow-y-auto overscroll-contain rounded-lg border border-divider bg-content1 p-2 text-xs text-foreground shadow-lg"
      data-globe-card-region={region.regionCode}
      data-globe-card-type="external"
      data-testid="globe-external-tooltip"
      style={{ ...cardPlacement(point) }}
    >
      <div className="flex items-center gap-1.5 font-medium">
        <CountryFlag code={region.regionCode} />
        <span>{region.name}</span>
      </div>
      <div
        className="mt-1 text-[0.65rem] text-muted-data"
        data-testid="globe-card-summary"
      >
        {t("外部节点")} · {t("{count} 个主机", { count: region.hostCount })}
      </div>
      <ul className="mt-1 space-y-0.5">
        {region.hosts.map((host) => (
          <li
            key={host}
            className="truncate font-mono text-[0.68rem]"
            data-globe-card-host={host}
            data-testid="globe-card-external-host"
          >
            {host}
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30"
      data-map-layer="markers"
    >
      {layout.markers.map((marker) => {
        const regionCode = marker.regionCode;
        const isManaged = marker.type === "managed";
        const region = isManaged
          ? managedRegions.get(regionCode)
          : externalRegions.get(regionCode);

        if (!region) return null;
        const previewed = previewKey === marker.key;
        const pressed = markerIsPressed(selection, marker);
        const dimmed =
          relatedMarkerKeys !== null && !relatedMarkerKeys.has(marker.key);
        const position = pointToPercent(marker.point);
        const wrapperStyle: CSSProperties = {
          ...position,
          width: 0,
          height: 0,
        };

        if (isManaged) {
          const managed = region as GlobeRegionNode;
          const status = managedRegionStatus(managed);

          return (
            <div
              key={marker.key}
              className={`pointer-events-none absolute h-0 w-0 ${
                previewed ? "z-50" : "z-30"
              }`}
              data-map-marker-key={marker.key}
              data-map-marker-point={`${marker.point.x.toFixed(2)},${marker.point.y.toFixed(2)}`}
              style={wrapperStyle}
              onBlur={(event) => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                ) {
                  clearCloseTimer();
                  setPreviewKey((current) =>
                    current === marker.key ? null : current,
                  );
                }
              }}
              onFocus={() => openPreviewFromHover(marker.key)}
              onMouseEnter={() => openPreviewFromHover(marker.key)}
              onMouseLeave={() => {
                if (!touchRecently()) scheduleClose(marker.key);
              }}
              onPointerDown={handleMarkerPointerDown}
            >
              <button
                aria-label={t("选择地区 {name}，{count} 台服务器，{status}", {
                  name: managed.name,
                  count: managed.servers.length,
                  status: MANAGED_REGION_STATUS_LABEL[status],
                })}
                aria-pressed={pressed}
                className="group pointer-events-auto absolute left-0 top-0 flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-content1 md:h-8 md:w-8"
                data-globe-button="region"
                data-globe-marker="managed"
                data-globe-marker-dimmed={dimmed ? "true" : "false"}
                data-globe-marker-status={status}
                data-globe-marker-type="managed"
                data-globe-region={regionCode}
                style={{
                  opacity: dimmed ? 0.35 : 1,
                  transform: `translate(-50%, -50%) scale(${1 / zoom})`,
                }}
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectionChange(mapMarkerSelection("managed", regionCode));
                }}
              >
                <span
                  aria-hidden="true"
                  className="map-ripple-ring pointer-events-none absolute inset-0 rounded-full"
                  data-globe-marker-ring="true"
                  style={{
                    backgroundColor: MANAGED_REGION_STATUS_TONE[status],
                  }}
                />
                <span
                  aria-hidden="true"
                  className="map-ripple-ring pointer-events-none absolute inset-0 rounded-full"
                  data-globe-marker-ring="true"
                  style={{
                    animationDelay: "1.2s",
                    backgroundColor: MANAGED_REGION_STATUS_TONE[status],
                  }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none relative block h-3 w-3 rounded-full ring-2 ring-content1 transition-shadow"
                  data-globe-marker-dot="true"
                  style={{
                    backgroundColor: MANAGED_REGION_STATUS_TONE[status],
                    boxShadow: pressed
                      ? "0 0 0 3px var(--content1), 0 0 0 5px var(--primary)"
                      : undefined,
                  }}
                />
              </button>
              {previewed && renderManagedCard(managed, marker.point)}
            </div>
          );
        }

        const external = region as GlobeExternalRegionNode;

        return (
          <div
            key={marker.key}
            className={`pointer-events-none absolute h-0 w-0 ${
              previewed ? "z-50" : "z-30"
            }`}
            data-map-marker-key={marker.key}
            data-map-marker-point={`${marker.point.x.toFixed(2)},${marker.point.y.toFixed(2)}`}
            style={wrapperStyle}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null,
                )
              ) {
                clearCloseTimer();
                setPreviewKey((current) =>
                  current === marker.key ? null : current,
                );
              }
            }}
            onFocus={() => openPreviewFromHover(marker.key)}
            onMouseEnter={() => openPreviewFromHover(marker.key)}
            onMouseLeave={() => {
              if (!touchRecently()) scheduleClose(marker.key);
            }}
            onPointerDown={handleMarkerPointerDown}
          >
            <button
              aria-label={t("选择外部节点地区 {name}，{count} 个主机", {
                name: external.name,
                count: external.hostCount,
              })}
              aria-pressed={pressed}
              className="pointer-events-auto absolute left-0 top-0 flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-content1 md:h-8 md:w-8"
              data-globe-external-host-count={external.hostCount}
              data-globe-external-marker={regionCode}
              data-globe-external-region={regionCode}
              data-globe-marker="external"
              data-globe-marker-dimmed={dimmed ? "true" : "false"}
              data-globe-marker-type="external"
              style={{
                opacity: dimmed ? 0.35 : 1,
                transform: `translate(-50%, -50%) scale(${1 / zoom})`,
              }}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelectionChange(mapMarkerSelection("external", regionCode));
              }}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none block h-3 w-3 rotate-45 bg-warning ring-2 ring-content1 transition-shadow"
                data-globe-external-diamond="true"
                style={{
                  boxShadow: pressed
                    ? "0 0 0 3px var(--content1), 0 0 0 5px var(--primary)"
                    : undefined,
                }}
              />
            </button>
            {previewed && renderExternalCard(external, marker.point)}
          </div>
        );
      })}

      {layout.markers.length === 0 && (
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
