import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import type {
  GlobeModel,
  GlobeRegionView,
  GlobeSelection,
} from "../globe/model.ts";
import type { MapCardPlacement } from "./map-card-placement.ts";
import type { MapMarker, MapMarkerLayout } from "./map-marker-layout.ts";
import type { MapViewport } from "./use-map-viewport.ts";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { globeRegionViews } from "../globe/model.ts";

import { externalHostGroups } from "./map-detail.ts";
import { placeMapCard } from "./map-card-placement.ts";
import {
  MAP_MARKER_TYPE_COLOR,
  MANAGED_REGION_STATUS_LABEL,
  managedRegionStatus,
  managedServerStatusLabel,
} from "./map-status.ts";
import {
  mapMarkerSelection,
  markerButtonTransform,
} from "./map-marker-layout.ts";
import { pointToPercent } from "./projection.ts";

import { CountryFlag } from "@/components/country";
import { useI18n } from "@/i18n";

export interface MapMarkersLayerProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  zoom: number;
  view: MapViewport;
  layout: MapMarkerLayout;
  stageRef: RefObject<HTMLDivElement | null>;
  resetToken: number;
  relatedMarkerKeys: Set<string> | null;
  onSelectionChange: (next: GlobeSelection) => void;
}

function markerIsPressed(
  selection: GlobeSelection | null,
  marker: Pick<MapMarker, "regionCode">,
): boolean {
  return (
    selection?.kind === "region" && selection.regionCode === marker.regionCode
  );
}

const CARD_CLASS =
  "pointer-events-auto fixed z-50 overflow-y-auto overscroll-contain rounded-lg border border-divider bg-content1 p-2 text-xs text-foreground shadow-lg select-text";

/**
 * Marker overlay entry point: one static dot with a small halo per locatable
 * region. Fill color distinguishes managed-server regions from external-only
 * regions. Hit targets and preview cards share the fixed anchor from
 * map-marker-layout.ts.
 */
export default function MapMarkersLayer({
  model,
  selection,
  zoom,
  view,
  layout,
  stageRef,
  resetToken,
  relatedMarkerKeys,
  onSelectionChange,
}: MapMarkersLayerProps) {
  const { t } = useI18n();
  const regionViews = useMemo(() => globeRegionViews(model), [model]);
  const regionByCode = useMemo(
    () => new Map(regionViews.map((region) => [region.regionCode, region])),
    [regionViews],
  );
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [cardPlacement, setCardPlacement] = useState<MapCardPlacement | null>(
    null,
  );
  const closeTimer = useRef<number | null>(null);
  const previewCardRef = useRef<HTMLDivElement | null>(null);
  const touchAt = useRef(Number.NEGATIVE_INFINITY);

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
      closeTimer.current = null;
      const markerWrapper = document.querySelector(
        `[data-map-marker-key="${key}"]`,
      );
      const stillHovered =
        previewCardRef.current?.matches(":hover") ||
        markerWrapper?.matches(":hover");

      if (stillHovered) return;
      setPreviewKey((current) => (current === key ? null : current));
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

  const recomputeCardPlacement = () => {
    if (!previewKey || !stageRef?.current) {
      setCardPlacement(null);

      return;
    }
    const stage = stageRef.current;
    const markerButton = stage.querySelector<HTMLElement>(
      `[data-map-marker-key="${previewKey}"] button`,
    );
    const stageRect = stage.getBoundingClientRect();

    if (!markerButton || stageRect.width <= 0 || stageRect.height <= 0) {
      setCardPlacement(null);

      return;
    }
    const anchorRect = markerButton.getBoundingClientRect();
    const next = placeMapCard(
      {
        x: anchorRect.left + anchorRect.width / 2,
        y: anchorRect.top + anchorRect.height / 2,
      },
      {
        left: stageRect.left,
        top: stageRect.top,
        width: stageRect.width,
        height: stageRect.height,
      },
    );

    setCardPlacement((previous) =>
      previous &&
      Math.abs(previous.left - next.left) < 0.5 &&
      Math.abs(previous.top - next.top) < 0.5 &&
      Math.abs(previous.width - next.width) < 0.5 &&
      Math.abs(previous.maxHeight - next.maxHeight) < 0.5
        ? previous
        : next,
    );
  };

  useLayoutEffect(() => {
    recomputeCardPlacement();
  }, [
    previewKey,
    view?.x,
    view?.y,
    view?.zoom,
    zoom,
    selection,
    model,
    stageRef,
  ]);

  useEffect(() => {
    if (!previewKey) return;
    const update = () => recomputeCardPlacement();

    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);

    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [previewKey, view?.x, view?.y, view?.zoom, model]);

  useEffect(() => {
    clearCloseTimer();
    setPreviewKey(null);
    setCardPlacement(null);
  }, [resetToken]);

  useEffect(() => () => clearCloseTimer(), []);

  const keepPreviewFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;

    if (
      next &&
      (event.currentTarget.contains(next) ||
        previewCardRef.current?.contains(next))
    ) {
      return;
    }
    if (previewKey) {
      clearCloseTimer();
      setPreviewKey((current) => (current === previewKey ? null : current));
    }
  };

  const renderRegionCard = (region: GlobeRegionView) => {
    const status = region.managed
      ? managedRegionStatus(region.managed)
      : undefined;
    const externalHosts = externalHostGroups(region.externalNodes);

    return (
      <>
        <div className="flex items-center gap-1.5 font-medium">
          <CountryFlag code={region.regionCode} />
          <span>{region.name}</span>
        </div>
        <div
          className="mt-1 text-[0.65rem] text-muted-data"
          data-testid="globe-card-summary"
        >
          {[
            region.serverCount > 0
              ? t("{count} 台服务器", { count: region.serverCount })
              : null,
            status ? MANAGED_REGION_STATUS_LABEL[status] : null,
            region.externalCount > 0
              ? t("{count} 个外部节点", { count: region.externalCount })
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {region.servers.length > 0 && (
          <>
            <div className="mt-1 text-[0.65rem] font-medium text-muted-data">
              {t("服务器")}
            </div>
            <ul className="mt-0.5 space-y-0.5">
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
          </>
        )}
        {externalHosts.length > 0 && (
          <>
            <div className="mt-1 text-[0.65rem] font-medium text-muted-data">
              {t("外部节点")}
            </div>
            <ul className="mt-0.5 space-y-0.5">
              {externalHosts.map((host) => {
                const resolved = host.endpoints.filter(
                  (endpoint) => endpoint.ip && endpoint.ip !== host.host,
                );
                const own =
                  resolved.length === 0
                    ? host.endpoints.find(
                        (endpoint) => endpoint.ip === host.host,
                      )
                    : undefined;

                return (
                  <li
                    key={host.host}
                    className="py-0.5"
                    data-globe-card-host={host.host}
                  >
                    <div
                      className="truncate font-mono text-[0.68rem]"
                      data-testid="globe-card-external-host"
                    >
                      {host.host}
                    </div>
                    {resolved.map((endpoint) => (
                      <div
                        key={endpoint.ip}
                        className="break-all font-mono text-[0.62rem] text-muted-data"
                        data-globe-card-host-ip={endpoint.ip}
                        data-testid="globe-card-external-ip"
                      >
                        {endpoint.ip}
                        {endpoint.ports.length > 0 &&
                          ` · ${t("端口 {ports}", {
                            ports: endpoint.ports.join("、"),
                          })}`}
                      </div>
                    ))}
                    {own && own.ports.length > 0 && (
                      <div
                        className="font-mono text-[0.62rem] text-muted-data"
                        data-globe-card-host-ports={own.ports.join(",")}
                        data-testid="globe-card-external-ports"
                      >
                        {t("端口 {ports}", {
                          ports: own.ports.join("、"),
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </>
    );
  };

  const previewMarker =
    previewKey !== null
      ? layout.markers.find((marker) => marker.key === previewKey)
      : undefined;
  const previewRegion =
    previewMarker !== undefined
      ? regionByCode.get(previewMarker.regionCode)
      : undefined;
  const portalHost =
    typeof document !== "undefined"
      ? (stageRef?.current?.parentElement ?? null)
      : null;
  const cardNode =
    previewMarker && cardPlacement && previewRegion ? (
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
      <div
        ref={previewCardRef}
        aria-label={previewRegion.name ?? previewMarker.regionCode}
        className={CARD_CLASS}
        data-globe-card="true"
        data-globe-card-region={previewMarker.regionCode}
        data-globe-card-type={previewMarker.type}
        data-testid={
          previewMarker.type === "managed"
            ? "globe-region-tooltip"
            : "globe-external-tooltip"
        }
        role="dialog"
        style={{
          left: `${cardPlacement.left}px`,
          maxHeight: `${cardPlacement.maxHeight}px`,
          top: `${cardPlacement.top}px`,
          width: `${cardPlacement.width}px`,
        }}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          const markerWrapper = document.querySelector(
            `[data-map-marker-key="${previewMarker.key}"]`,
          );

          if (
            next &&
            (event.currentTarget.contains(next) ||
              (markerWrapper && markerWrapper.contains(next)))
          ) {
            return;
          }
          clearCloseTimer();
          setPreviewKey((current) =>
            current === previewMarker.key ? null : current,
          );
        }}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onMouseEnter={() => clearCloseTimer()}
        onMouseLeave={() => {
          if (!touchRecently()) scheduleClose(previewMarker.key);
        }}
        onPointerDown={(event) => {
          event.stopPropagation();
          event.currentTarget.focus({ preventScroll: true });
        }}
        onWheel={(event) => event.stopPropagation()}
      >
        {renderRegionCard(previewRegion)}
      </div>
    ) : null;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30"
      data-map-layer="markers"
    >
      {layout.markers.map((marker) => {
        const regionCode = marker.regionCode;
        const isManaged = marker.type === "managed";
        const view = regionByCode.get(regionCode);

        if (!view) return null;
        const previewed = previewKey === marker.key;
        const pressed = markerIsPressed(selection, marker);
        const dimmed =
          relatedMarkerKeys !== null && !relatedMarkerKeys.has(marker.key);
        const color = MAP_MARKER_TYPE_COLOR[marker.type];
        const position = pointToPercent(marker.point);
        const wrapperStyle: CSSProperties = {
          ...position,
          width: 0,
          height: 0,
        };
        const status = view.managed
          ? managedRegionStatus(view.managed)
          : undefined;
        const label = isManaged
          ? t("选择地区 {name}，{count} 台服务器，{status}", {
              name: view.name,
              count: view.serverCount,
              status:
                MANAGED_REGION_STATUS_LABEL[managedRegionStatus(view.managed!)],
            })
          : t("选择外部节点地区 {name}，{count} 个外部节点", {
              name: view.name || regionCode,
              count: view.externalCount,
            });

        return (
          <div
            key={marker.key}
            className={`pointer-events-none absolute h-0 w-0 ${
              previewed ? "z-50" : "z-30"
            }`}
            data-map-marker-key={marker.key}
            data-map-marker-point={`${marker.point.x.toFixed(2)},${marker.point.y.toFixed(2)}`}
            style={wrapperStyle}
            onBlur={keepPreviewFocus}
            onFocus={() => openPreviewFromHover(marker.key)}
            onMouseEnter={() => openPreviewFromHover(marker.key)}
            onMouseLeave={() => {
              if (!touchRecently()) scheduleClose(marker.key);
            }}
            onPointerDown={handleMarkerPointerDown}
          >
            <button
              aria-label={label}
              aria-pressed={pressed}
              className={`group pointer-events-auto absolute left-0 top-0 flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-content1 md:h-8 md:w-8`}
              data-globe-button={isManaged ? "region" : undefined}
              data-globe-external-host-count={view.externalCount}
              data-globe-external-marker={isManaged ? undefined : regionCode}
              data-globe-external-region={isManaged ? undefined : regionCode}
              data-globe-marker={marker.type}
              data-globe-marker-dimmed={dimmed ? "true" : "false"}
              data-globe-marker-status={status}
              data-globe-marker-type={marker.type}
              data-globe-region={isManaged ? regionCode : undefined}
              style={{
                opacity: dimmed ? 0.35 : 1,
                transform: markerButtonTransform(zoom),
              }}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelectionChange(mapMarkerSelection(marker.type, regionCode));
              }}
            >
              <span
                aria-hidden="true"
                className="map-marker-halo pointer-events-none absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                data-globe-marker-halo="true"
                style={{ backgroundColor: color }}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none relative block h-2.5 w-2.5 rounded-full ring-2 ring-content1"
                data-globe-marker-dot="true"
                style={{
                  backgroundColor: color,
                  boxShadow: pressed
                    ? "0 0 0 3px var(--content1), 0 0 0 5px var(--primary)"
                    : undefined,
                }}
              />
            </button>
          </div>
        );
      })}

      {cardNode && portalHost ? createPortal(cardNode, portalHost) : cardNode}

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
