/* eslint-disable jsx-a11y/no-noninteractive-element-interactions */
import type {
  GlobeLineMember,
  GlobeLineResultGroup,
  GlobeModel,
  GlobeSelection,
} from "./model.ts";

import { useCallback, useEffect, useRef, useState } from "react";
import { geoDistance, geoInterpolate, geoOrthographic } from "d3-geo";

import { layoutFlagNodes } from "./flag-layout.ts";
import { LAND_DOTS } from "./land-dots.ts";
import { REGION_COORDINATES } from "./region-coordinates.ts";
import {
  formatGlobeGroupResult,
  formatGlobeLineSummary,
  globeLineSummary,
  globeMemberResultLabel,
  sameGlobeSelection,
  segmentMatchesSelection,
  selectionLabel,
} from "./model.ts";

import { CountryFlag, countryFlagUrl } from "@/components/country";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import { useI18n } from "@/i18n";
import { countryDisplayName, regionName } from "@/lib/regions";
import { MAX_GLOBE_DETAIL_MEMBERS } from "@/lib/render-limit";
import { formatHostPort } from "@/pages/forward/path-view";
import { useThemeContext } from "@/themes/context";

const RAD = Math.PI / 180;
const DEFAULT_ROTATION = { lon: 161, lat: 21 };
const FLAG_GAP = 3;
const FLAG_PADDING = 4;
const FLAG_TOUCH_SIZE = 44;

function flagDimensions(mobile: boolean, size: "compact" | "large") {
  const width = mobile ? 28 : size === "large" ? 28 : 24;

  return { width, height: width * 0.75 };
}

interface Rotation {
  lon: number;
  lat: number;
}

interface Point {
  x: number;
  y: number;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface LineGeometry {
  mid: Point | null;
  polylines: Point[][];
}

interface NodeHit {
  regionCode: string;
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
}

interface LineHit {
  from: string;
  to: string;
  polylines: Point[][];
}

interface GeometryState {
  nodes: Map<
    string,
    { x: number; y: number; r: number; halfWidth: number; halfHeight: number }
  >;
  lines: Map<string, LineGeometry>;
  hitNodes: NodeHit[];
  hitLines: LineHit[];
}

interface Palette {
  surface: string;
  border: string;
  land: string;
  foreground: string;
  muted: string;
  primary: string;
  danger: string;
  warning: string;
}

function readPalette(): Palette {
  if (typeof document === "undefined") {
    return {
      surface: "#ffffff",
      border: "#e5e5e5",
      land: "#a3a3a3",
      foreground: "#0a0a0a",
      muted: "#626973",
      primary: "#262626",
      danger: "#dc2626",
      warning: "#d97706",
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback;

  return {
    surface: read("--content1", "#ffffff"),
    border: read("--border", "#e5e5e5"),
    land: read("--default-400", "#a3a3a3"),
    foreground: read("--foreground", "#0a0a0a"),
    muted: read("--muted-data", "#626973"),
    primary: read("--primary", "#262626"),
    danger: read("--danger", "#dc2626"),
    warning: read("--warning", "#d97706"),
  };
}

function toCamera(
  lon: number,
  lat: number,
  centerLon: number,
  centerLat: number,
) {
  const lam = lon * RAD;
  const phi = lat * RAD;
  const lam0 = centerLon * RAD;
  const phi0 = centerLat * RAD;
  const cosPhi = Math.cos(phi);
  const x = cosPhi * Math.sin(lam);
  const y = Math.sin(phi);
  const z = cosPhi * Math.cos(lam);
  const x1 = x * Math.cos(lam0) - z * Math.sin(lam0);
  const z1 = x * Math.sin(lam0) + z * Math.cos(lam0);
  const y2 = y * Math.cos(phi0) - z1 * Math.sin(phi0);
  const z2 = y * Math.sin(phi0) + z1 * Math.cos(phi0);

  return { x: x1, y: y2, z: z2 };
}

function distanceToPolyline(
  polylines: Point[][],
  x: number,
  y: number,
): number {
  let best = Number.POSITIVE_INFINITY;

  for (const polyline of polylines) {
    for (let i = 0; i < polyline.length - 1; i += 1) {
      const a = polyline[i];
      const b = polyline[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lengthSq = dx * dx + dy * dy;
      let t = lengthSq > 0 ? ((x - a.x) * dx + (y - a.y) * dy) / lengthSq : 0;

      t = Math.max(0, Math.min(1, t));
      const pxx = a.x + t * dx;
      const pyy = a.y + t * dy;
      const d = Math.hypot(x - pxx, y - pyy);

      if (d < best) best = d;
    }
    if (polyline.length === 1) {
      const d = Math.hypot(x - polyline[0].x, y - polyline[0].y);

      if (d < best) best = d;
    }
  }

  return best;
}

function boxesOverlap(a: Box, b: Box): boolean {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  polyline: Point[],
  color: string,
  size: number,
) {
  if (polyline.length < 2) return;
  const last = polyline[polyline.length - 1];
  const prev = polyline[polyline.length - 2];
  const angle = Math.atan2(last.y - prev.y, last.x - prev.x);

  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(last.x, last.y);
  ctx.lineTo(
    last.x - size * Math.cos(angle - Math.PI / 7),
    last.y - size * Math.sin(angle - Math.PI / 7),
  );
  ctx.lineTo(
    last.x - size * Math.cos(angle + Math.PI / 7),
    last.y - size * Math.sin(angle + Math.PI / 7),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function parseSelectValue(value: string): GlobeSelection | null {
  if (!value) return null;
  if (value === "unlocated") return { kind: "unlocated" };
  const split = value.indexOf(":");

  if (split < 0) return null;
  const kind = value.slice(0, split);
  const rest = value.slice(split + 1);

  if (kind === "region") return { kind: "region", regionCode: rest };
  if (kind === "server") {
    const serverId = Number(rest);

    return Number.isFinite(serverId) ? { kind: "server", serverId } : null;
  }
  if (kind === "line") {
    const [from, to] = rest.split(">");

    if (from && to) return { kind: "line", from, to };
  }

  return null;
}

function selectionSelectValue(selection: GlobeSelection | null): string {
  if (!selection) return "";
  if (selection.kind === "unlocated") return "unlocated";
  if (selection.kind === "region") return `region:${selection.regionCode}`;
  if (selection.kind === "server") return `server:${selection.serverId}`;

  return `line:${selection.from}>${selection.to}`;
}

export interface GlobeViewProps {
  model: GlobeModel;
  selection: GlobeSelection | null;
  onSelectionChange: (selection: GlobeSelection | null) => void;
  onFailure: () => void;
  size?: "compact" | "large";
}

export default function GlobeView({
  model,
  selection,
  onSelectionChange,
  onFailure,
  size = "compact",
}: GlobeViewProps) {
  const { t } = useI18n();
  const { effectiveMode } = useThemeContext();
  const mobile = useMobileBreakpoint();
  const [hoveredRegionCode, setHoveredRegionCode] = useState<string | null>(
    null,
  );
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const skyRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const regionButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const lineButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const rotationRef = useRef<Rotation>({ ...DEFAULT_ROTATION });
  const modelRef = useRef(model);
  const selectionRef = useRef(selection);
  const paletteRef = useRef<Palette>(readPalette());
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onFailureRef = useRef(onFailure);
  const inViewRef = useRef(typeof IntersectionObserver === "undefined");
  const draggingRef = useRef(false);
  const failureReportedRef = useRef(false);
  const rafRef = useRef(0);
  const geometryRef = useRef<GeometryState>({
    nodes: new Map(),
    lines: new Map(),
    hitNodes: [],
    hitLines: [],
  });
  const hoveredRegionRef = useRef<string | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lon: number;
    lat: number;
    moved: boolean;
    targetSelection: GlobeSelection | null;
  } | null>(null);

  modelRef.current = model;
  selectionRef.current = selection;
  hoveredRegionRef.current = hoveredRegionCode;
  onSelectionChangeRef.current = onSelectionChange;
  onFailureRef.current = onFailure;

  const reportFailure = useCallback(() => {
    if (failureReportedRef.current) return;
    failureReportedRef.current = true;
    onFailureRef.current();
  }, []);

  const select = useCallback((next: GlobeSelection) => {
    const current = selectionRef.current;

    onSelectionChangeRef.current(
      sameGlobeSelection(current, next) ? null : next,
    );
  }, []);

  const setButton = useCallback(
    (
      button: HTMLButtonElement | undefined,
      x: number,
      y: number,
      visible: boolean,
    ) => {
      if (!button) return;
      if (!visible) {
        button.style.visibility = "hidden";
        button.style.pointerEvents = "none";
        button.tabIndex = -1;

        return;
      }
      button.style.visibility = "visible";
      button.style.pointerEvents = "auto";
      button.tabIndex = 0;
      button.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    },
    [],
  );

  const drawNow = useCallback(() => {
    rafRef.current = 0;
    const canvas = canvasRef.current;
    const sky = skyRef.current;

    if (
      !canvas ||
      !sky ||
      typeof document === "undefined" ||
      document.hidden ||
      !inViewRef.current
    ) {
      return;
    }
    const width = sky.clientWidth;
    const height = sky.clientHeight;

    if (width < 10 || height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    let ctx: CanvasRenderingContext2D | null = null;

    try {
      ctx = canvas.getContext("2d");
    } catch {
      reportFailure();

      return;
    }
    if (!ctx) {
      reportFailure();

      return;
    }

    try {
      const currentModel = modelRef.current;
      const currentSelection = selectionRef.current;
      const colors = paletteRef.current;
      const rotation = rotationRef.current;
      const dragging = draggingRef.current;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2;
      const radius = Math.max(40, Math.min(width * 0.43, height * 0.44));
      const projection = geoOrthographic()
        .rotate([-rotation.lon, -rotation.lat])
        .scale(radius)
        .translate([cx, cy])
        .clipAngle(90);

      // Sphere
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = colors.surface;
      ctx.fill();
      ctx.strokeStyle = colors.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      // Local Natural Earth land dots
      const cosLat0 = Math.cos(rotation.lat * RAD);
      const sinLat0 = Math.sin(rotation.lat * RAD);
      const dotStep = dragging ? 2 : 1;

      ctx.save();
      ctx.fillStyle = colors.land;
      for (let idx = 0; idx < LAND_DOTS.length; idx += dotStep * 2) {
        const dotLon = LAND_DOTS[idx];
        const dotLat = LAND_DOTS[idx + 1];
        const latRad = dotLat * RAD;

        if (
          Math.cos(latRad) * cosLat0 * Math.cos((dotLon - rotation.lon) * RAD) +
            Math.sin(latRad) * sinLat0 <=
          0.005
        ) {
          continue;
        }
        const point = projection([dotLon, dotLat]);

        if (!point) continue;
        ctx.fillRect(point[0] - 0.7, point[1] - 0.7, 1.5, 1.5);
      }
      ctx.restore();

      // Point projection itself does not apply D3's stream clipping. Keep the
      // projected endpoints for arc clipping, but only draw front-facing nodes.
      const projectedRegions = new Map<string, Point & { visible: boolean }>();
      const projectedRegionCoords = new Map<
        string,
        readonly [number, number]
      >();

      for (const region of currentModel.regions) {
        projectedRegionCoords.set(region.regionCode, region.coordinates);
      }
      for (const line of currentModel.lines) {
        for (const code of [line.from, line.to]) {
          if (projectedRegionCoords.has(code)) continue;
          const coordinates = REGION_COORDINATES[code];

          if (coordinates) projectedRegionCoords.set(code, coordinates);
        }
      }
      for (const [code, coordinates] of projectedRegionCoords) {
        const [lon, lat] = coordinates;
        const point = projection([lon, lat]);

        if (point) {
          projectedRegions.set(code, {
            x: point[0],
            y: point[1],
            visible: toCamera(lon, lat, rotation.lon, rotation.lat).z > 0.005,
          });
        }
      }

      const { width: flagWidth, height: flagHeight } = flagDimensions(
        mobile,
        size,
      );
      const flagLayout = layoutFlagNodes(
        currentModel.regions.flatMap((region) => {
          const point = projectedRegions.get(region.regionCode);

          return point?.visible
            ? [
                {
                  key: region.regionCode,
                  x: point.x,
                  y: point.y,
                  width: flagWidth,
                  height: flagHeight,
                },
              ]
            : [];
        }),
        { width, height, padding: FLAG_PADDING, gap: FLAG_GAP },
      );
      const nodeCenter = (regionCode: string): Point | undefined => {
        const point = projectedRegions.get(regionCode);

        if (!point?.visible) return point;

        return flagLayout.get(regionCode) ?? point;
      };
      const nodesGeometry = new Map<
        string,
        {
          x: number;
          y: number;
          r: number;
          halfWidth: number;
          halfHeight: number;
        }
      >();
      const linesGeometry = new Map<string, LineGeometry>();
      const hitNodes: NodeHit[] = [];
      const hitLines: LineHit[] = [];
      const nodeBoxes: Box[] = [];

      // Lines first (behind the nodes). Same-region rules stay available
      // through region details and the selector, but do not draw loops.
      for (const line of currentModel.lines) {
        if (line.isLoop) continue;
        const lineSelected =
          currentSelection?.kind === "line" &&
          currentSelection.from === line.from &&
          currentSelection.to === line.to;
        const polylines: Point[][] = [];
        let mid: Point | null = null;
        const fromPoint = projectedRegions.get(line.from);
        const toPoint = projectedRegions.get(line.to);

        if (fromPoint && toPoint) {
          const fromCoord = projectedRegionCoords.get(line.from);
          const toCoord = projectedRegionCoords.get(line.to);

          if (fromCoord && toCoord) {
            const fromCenter = nodeCenter(line.from) ?? fromPoint;
            const toCenter = nodeCenter(line.to) ?? toPoint;
            const fromOffset = {
              x: fromCenter.x - fromPoint.x,
              y: fromCenter.y - fromPoint.y,
            };
            const toOffset = {
              x: toCenter.x - toPoint.x,
              y: toCenter.y - toPoint.y,
            };
            const interpolate = geoInterpolate([...fromCoord], [...toCoord]);
            const angular = geoDistance([...fromCoord], [...toCoord]);
            const steps = Math.max(
              12,
              Math.min(48, Math.ceil(angular / (Math.PI / 36))),
            );
            const lift = 0.1 + 0.06 * Math.min(1, angular / Math.PI);
            const reverseKey = `${line.to}>${line.from}`;
            const side = line.hasReverse ? (line.key < reverseKey ? 1 : -1) : 0;
            const dx = toPoint.x - fromPoint.x;
            const dy = toPoint.y - fromPoint.y;
            const chord = Math.hypot(dx, dy) || 1;
            const perpX = -dy / chord;
            const perpY = dx / chord;
            const current: Point[] = [];
            let midCandidate: Point | null = null;

            for (let i = 0; i <= steps; i += 1) {
              const tt = i / steps;
              const [lon, lat] = interpolate(tt);
              const camera = toCamera(lon, lat, rotation.lon, rotation.lat);

              if (camera.z <= 0.01) {
                if (current.length > 1) polylines.push([...current]);
                current.length = 0;

                continue;
              }
              const sinT = Math.sin(Math.PI * tt);
              const liftFactor = 1 + lift * sinT;
              let x = cx + radius * camera.x * liftFactor;
              let y = cy - radius * camera.y * liftFactor;

              if (side !== 0) {
                const offset = side * 9 * sinT;

                x += perpX * offset;
                y += perpY * offset;
              }
              const offsetT = 1 - tt;

              x += fromOffset.x * offsetT + toOffset.x * tt;
              y += fromOffset.y * offsetT + toOffset.y * tt;
              if (i === Math.floor(steps / 2)) {
                midCandidate = { x, y };
              }
              current.push({ x, y });
            }
            if (current.length > 1) polylines.push([...current]);
            if (polylines.length > 0) {
              mid =
                midCandidate ??
                polylines[0][Math.floor(polylines[0].length / 2)];
            }
          }
        }

        linesGeometry.set(line.key, { mid, polylines });
        if (mid && polylines.length > 0) {
          hitLines.push({ from: line.from, to: line.to, polylines });
        }

        const active =
          !currentSelection ||
          lineSelected ||
          (currentSelection.kind !== "line" &&
            line.members.some((member) =>
              segmentMatchesSelection(member, currentSelection),
            ));

        if (polylines.length === 0) continue;
        const strokeColor = line.paused
          ? colors.warning
          : lineSelected
            ? colors.primary
            : colors.foreground;

        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        const tracePolylines = () => {
          for (const polyline of polylines) {
            if (polyline.length === 0) continue;
            ctx.beginPath();
            ctx.moveTo(polyline[0].x, polyline[0].y);
            for (let i = 1; i < polyline.length; i += 1) {
              ctx.lineTo(polyline[i].x, polyline[i].y);
            }
            ctx.stroke();
          }
        };

        if (lineSelected) {
          ctx.globalAlpha = 0.18;
          ctx.strokeStyle = colors.primary;
          ctx.lineWidth = 7;
          ctx.setLineDash([]);
          tracePolylines();
        }

        ctx.globalAlpha = lineSelected ? 1 : active ? 0.78 : 0.18;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = lineSelected ? 2.6 : 1.7;
        ctx.setLineDash(line.paused ? [6, 4] : []);
        tracePolylines();
        ctx.setLineDash([]);

        let lastPolyline: Point[] | undefined;

        for (let i = polylines.length - 1; i >= 0; i -= 1) {
          if (polylines[i].length >= 2) {
            lastPolyline = polylines[i];
            break;
          }
        }

        if (lastPolyline) {
          drawArrowHead(ctx, lastPolyline, strokeColor, lineSelected ? 8 : 6.5);
        }
        if (line.offline && mid) {
          ctx.globalAlpha = 1;
          ctx.beginPath();
          ctx.arc(mid.x, mid.y, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = colors.danger;
          ctx.fill();
          ctx.strokeStyle = colors.surface;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        ctx.restore();
      }

      // External landing dots are display-only and aggregate by region. An
      // external-only region's dot sits at the line end; a region that also
      // has a managed flag keeps both visible with the dot offset clear of it.
      const flagBoxes = Array.from(flagLayout.entries()).map(([key, pos]) => ({
        key,
        left: pos.x - flagWidth / 2 - 2,
        top: pos.y - flagHeight / 2 - 2,
        right: pos.x + flagWidth / 2 + 2,
        bottom: pos.y + flagHeight / 2 + 2,
      }));
      const dotRadius = mobile ? 3.6 : 3.2;
      const dotHalo = dotRadius + 4;

      for (const regionCode of currentModel.externalLandingRegions) {
        const point = projectedRegions.get(regionCode);

        if (!point?.visible) continue;
        const flag = flagLayout.get(regionCode);
        let dot = { x: point.x, y: point.y };

        if (flag) {
          const gap = dotRadius + 8;
          const candidates = [
            { x: flag.x + flagWidth / 2 + gap, y: flag.y },
            { x: flag.x - flagWidth / 2 - gap, y: flag.y },
            { x: flag.x, y: flag.y + flagHeight / 2 + gap },
            { x: flag.x, y: flag.y - flagHeight / 2 - gap },
            {
              x: flag.x + flagWidth / 2 + gap,
              y: flag.y - flagHeight / 2 - gap,
            },
            {
              x: flag.x + flagWidth / 2 + gap,
              y: flag.y + flagHeight / 2 + gap,
            },
            {
              x: flag.x - flagWidth / 2 - gap,
              y: flag.y - flagHeight / 2 - gap,
            },
            {
              x: flag.x - flagWidth / 2 - gap,
              y: flag.y + flagHeight / 2 + gap,
            },
          ];
          const valid = candidates.find((candidate) => {
            if (
              candidate.x < dotHalo ||
              candidate.x > width - dotHalo ||
              candidate.y < dotHalo ||
              candidate.y > height - dotHalo
            ) {
              return false;
            }
            const box = {
              left: candidate.x - dotRadius,
              top: candidate.y - dotRadius,
              right: candidate.x + dotRadius,
              bottom: candidate.y + dotRadius,
            };

            return !flagBoxes.some((flagBox) => boxesOverlap(box, flagBox));
          });

          dot = valid ?? {
            x: Math.max(dotHalo, Math.min(width - dotHalo, candidates[0].x)),
            y: Math.max(dotHalo, Math.min(height - dotHalo, candidates[0].y)),
          };
        }

        ctx.save();
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dotHalo, 0, Math.PI * 2);
        ctx.fillStyle = colors.warning;
        ctx.globalAlpha = 0.18;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = colors.warning;
        ctx.fill();
        ctx.strokeStyle = colors.surface;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }

      // Region flags are rendered in the DOM overlay; keep their hit targets
      // and collision boxes aligned with the resolved flag centers.
      for (const region of currentModel.regions) {
        const point = projectedRegions.get(region.regionCode);
        const regionButton = regionButtonsRef.current.get(region.regionCode);

        if (!point?.visible) {
          setButton(regionButton, 0, 0, false);
          continue;
        }
        const center = nodeCenter(region.regionCode) ?? point;
        const halfWidth = flagWidth / 2;
        const halfHeight = flagHeight / 2;
        const r = Math.max(halfWidth, halfHeight);

        nodesGeometry.set(region.regionCode, {
          x: center.x,
          y: center.y,
          r,
          halfWidth,
          halfHeight,
        });
        hitNodes.push({
          regionCode: region.regionCode,
          x: center.x,
          y: center.y,
          halfWidth,
          halfHeight,
        });
        nodeBoxes.push({
          left: center.x - halfWidth - 4,
          top: center.y - halfHeight - 4,
          right: center.x + halfWidth + 4,
          bottom: center.y + halfHeight + 4,
        });
        setButton(regionButton, center.x, center.y, true);
      }

      const tooltip = tooltipRef.current;
      const activeHoveredRegion = hoveredRegionRef.current;
      const hoveredNode = activeHoveredRegion
        ? nodesGeometry.get(activeHoveredRegion)
        : undefined;

      if (tooltip) {
        if (!hoveredNode) {
          tooltip.style.visibility = "hidden";
          tooltip.style.opacity = "0";
        } else {
          const tooltipWidth = tooltip.offsetWidth;
          const tooltipHeight = tooltip.offsetHeight;
          const margin = 4;
          const maxX = Math.max(margin, width - tooltipWidth - margin);
          const left = Math.max(
            margin,
            Math.min(maxX, hoveredNode.x - tooltipWidth / 2),
          );
          const top = Math.max(
            margin,
            Math.min(
              Math.max(margin, height - tooltipHeight - margin),
              hoveredNode.y - hoveredNode.halfHeight - 8 - tooltipHeight,
            ),
          );

          tooltip.style.visibility = "visible";
          tooltip.style.opacity = "1";
          tooltip.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
        }
      }

      const placedBoxes: Box[] = [...nodeBoxes];

      // Line badges are secondary to the nodes and their hit targets. Keep
      // the arc selectable even when there is no room for a badge.
      for (const [key, button] of lineButtonsRef.current) {
        const mid = linesGeometry.get(key)?.mid;
        const badgeWidth = mid && !dragging ? button.offsetWidth : 0;
        let position: Point | undefined;

        if (mid && badgeWidth > 0) {
          const badgeHeight = button.offsetHeight;

          for (const offset of [0, -24, 24, -40, 40]) {
            const y = mid.y + offset;
            const box = {
              left: mid.x - badgeWidth / 2 - 2,
              right: mid.x + badgeWidth / 2 + 2,
              top: y - badgeHeight / 2 - 2,
              bottom: y + badgeHeight / 2 + 2,
            };

            if (
              box.left >= 0 &&
              box.right <= width &&
              box.top >= 0 &&
              box.bottom <= height &&
              !placedBoxes.some((placed) => boxesOverlap(box, placed))
            ) {
              placedBoxes.push(box);
              position = { x: mid.x, y };
              break;
            }
          }
        }
        setButton(
          button,
          position?.x ?? 0,
          position?.y ?? 0,
          Boolean(position),
        );
      }

      geometryRef.current = {
        nodes: nodesGeometry,
        lines: linesGeometry,
        hitNodes,
        hitLines,
      };
    } catch {
      reportFailure();
    }
  }, [mobile, reportFailure, setButton, size]);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof window === "undefined") return;
    rafRef.current = window.requestAnimationFrame(() => drawNow());
  }, [drawNow]);

  useEffect(() => {
    scheduleDraw();
  }, [model, selection, effectiveMode, scheduleDraw]);

  useEffect(() => {
    scheduleDraw();
  }, [hoveredRegionCode, scheduleDraw]);

  useEffect(() => {
    paletteRef.current = readPalette();
    scheduleDraw();
  }, [effectiveMode, scheduleDraw]);

  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const target = document.documentElement;
    const observer = new MutationObserver(() => {
      paletteRef.current = readPalette();
      scheduleDraw();
    });

    observer.observe(target, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });

    return () => observer.disconnect();
  }, [scheduleDraw]);

  useEffect(() => {
    const sky = skyRef.current;

    if (!sky) return;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => scheduleDraw())
        : null;

    resizeObserver?.observe(sky);
    if (!resizeObserver) scheduleDraw();

    const intersectionObserver =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            const entry = entries[entries.length - 1];

            inViewRef.current = Boolean(entry?.isIntersecting);
            if (inViewRef.current) scheduleDraw();
          })
        : null;

    intersectionObserver?.observe(sky);
    if (!intersectionObserver) {
      inViewRef.current = true;
      scheduleDraw();
    }

    const onVisibilityChange = () => {
      if (!document.hidden) scheduleDraw();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [scheduleDraw]);

  const resetView = useCallback(() => {
    rotationRef.current = { ...DEFAULT_ROTATION };
    scheduleDraw();
  }, [scheduleDraw]);

  const hitTest = useCallback(
    (
      clientX: number,
      clientY: number,
      touch: boolean,
      targetSelection: GlobeSelection | null,
    ): GlobeSelection | null => {
      const sky = skyRef.current;
      const geometry = geometryRef.current;

      if (!sky) return null;
      const rect = sky.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      let nearest: NodeHit | undefined;
      let nearestDistance = Infinity;
      let onFlag: NodeHit | undefined;
      let onFlagDistance = Infinity;

      for (const node of geometry.hitNodes) {
        const dx = x - node.x;
        const dy = y - node.y;
        const distance = Math.hypot(dx, dy);
        const maxHalf = Math.max(node.halfWidth, node.halfHeight);
        const radius = touch ? Math.max(22, maxHalf + 8) : maxHalf + 8;

        if (distance <= radius && distance < nearestDistance) {
          nearest = node;
          nearestDistance = distance;
        }
        const pad = touch ? 1 : 4;

        if (
          Math.abs(dx) <= node.halfWidth + pad &&
          Math.abs(dy) <= node.halfHeight + pad &&
          distance < onFlagDistance
        ) {
          onFlag = node;
          onFlagDistance = distance;
        }
      }
      const directRegion = touch ? onFlag : (onFlag ?? nearest);

      if (directRegion) {
        return { kind: "region" as const, regionCode: directRegion.regionCode };
      }
      if (targetSelection && (!touch || targetSelection.kind === "line")) {
        return targetSelection;
      }

      let closestLine: LineHit | undefined;
      let closestLineDistance = 11;

      for (const line of geometry.hitLines) {
        const distance = distanceToPolyline(line.polylines, x, y);

        if (distance <= closestLineDistance) {
          closestLine = line;
          closestLineDistance = distance;
        }
      }

      return closestLine
        ? { kind: "line", from: closestLine.from, to: closestLine.to }
        : nearest
          ? { kind: "region", regionCode: nearest.regionCode }
          : targetSelection;
    },
    [],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement;
    const regionEl = target.closest<HTMLElement>("[data-globe-region]");
    const lineEl = target.closest<HTMLElement>("[data-globe-line]");
    let targetSelection: GlobeSelection | null = null;

    if (regionEl?.dataset.globeRegion) {
      targetSelection = {
        kind: "region",
        regionCode: regionEl.dataset.globeRegion,
      };
    } else if (lineEl?.dataset.globeLine) {
      const [from, to] = lineEl.dataset.globeLine.split(">");

      if (from && to) targetSelection = { kind: "line", from, to };
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lon: rotationRef.current.lon,
      lat: rotationRef.current.lat,
      moved: false,
      targetSelection,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can be unavailable in older embedded browsers.
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      drag.moved = true;
      draggingRef.current = true;
    }
    if (!drag.moved) return;
    rotationRef.current = {
      lon: drag.lon - dx * 0.35,
      lat: Math.max(-70, Math.min(70, drag.lat + dy * 0.35)),
    };
    scheduleDraw();
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    draggingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    if (drag.moved) {
      scheduleDraw();

      return;
    }
    const hit = hitTest(
      event.clientX,
      event.clientY,
      event.pointerType === "touch",
      drag.targetSelection,
    );

    if (hit) select(hit);
    scheduleDraw();
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      draggingRef.current = false;
      scheduleDraw();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 5 : 15;

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      rotationRef.current = {
        ...rotationRef.current,
        lon: rotationRef.current.lon - step,
      };
      scheduleDraw();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      rotationRef.current = {
        ...rotationRef.current,
        lon: rotationRef.current.lon + step,
      };
      scheduleDraw();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      rotationRef.current = {
        ...rotationRef.current,
        lat: Math.min(70, rotationRef.current.lat + step),
      };
      scheduleDraw();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      rotationRef.current = {
        ...rotationRef.current,
        lat: Math.max(-70, rotationRef.current.lat - step),
      };
      scheduleDraw();
    } else if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      resetView();
    } else if (event.key === "Escape" && selectionRef.current) {
      event.preventDefault();
      onSelectionChangeRef.current(null);
    }
  };

  const selectedRegion =
    selection?.kind === "region"
      ? model.regions.find(
          (region) => region.regionCode === selection.regionCode,
        )
      : undefined;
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
  const flagSize = flagDimensions(mobile, size);
  const hoveredRegion = hoveredRegionCode
    ? model.regions.find((region) => region.regionCode === hoveredRegionCode)
    : undefined;
  const selectedRegionLines = selectedRegion
    ? model.lines.filter(
        (line) =>
          line.from === selectedRegion.regionCode ||
          line.to === selectedRegion.regionCode,
      )
    : [];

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
    <div className="grid md:grid-cols-[minmax(0,1.55fr)_minmax(15rem,1fr)]">
      <div
        ref={skyRef}
        aria-label={t("可旋转点阵地球，方向键旋转，Home 复位")}
        className={`relative touch-none select-none overflow-hidden bg-default-50/40 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
          size === "large" ? "h-[300px] sm:h-[380px]" : "h-[220px] sm:h-[270px]"
        }`}
        role="application"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
      >
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
        />
        <div className="pointer-events-none absolute inset-0 z-10">
          {model.regions.map((region) => {
            const pressed =
              selection?.kind === "region" &&
              selection.regionCode === region.regionCode;
            const highlighted =
              pressed ||
              (selection?.kind === "server" &&
                region.servers.some(
                  (server) => server.id === selection.serverId,
                )) ||
              (selection?.kind === "line" &&
                (region.regionCode === selection.from ||
                  region.regionCode === selection.to));
            const offlineLabel = region.hasOffline ? `，${t("含离线")}` : "";
            const flagUrl = countryFlagUrl(region.regionCode);

            if (!flagUrl) return null;

            return (
              <button
                key={region.regionCode}
                ref={(el) => {
                  if (el) regionButtonsRef.current.set(region.regionCode, el);
                  else regionButtonsRef.current.delete(region.regionCode);
                }}
                aria-label={t("选择地区 {name}，{count} 个节点{offline}", {
                  name: region.name,
                  count: region.nodeCount,
                  offline: offlineLabel,
                })}
                aria-pressed={pressed}
                className="group pointer-events-none absolute left-0 top-0 flex items-center justify-center rounded-md bg-transparent outline-none"
                data-globe-button="region"
                data-globe-region={region.regionCode}
                style={{
                  width: mobile
                    ? FLAG_TOUCH_SIZE
                    : Math.max(30, flagSize.width + 8),
                  height: mobile
                    ? FLAG_TOUCH_SIZE
                    : Math.max(26, flagSize.height + 8),
                  transform: "translate(-9999px, -9999px)",
                  visibility: "hidden",
                }}
                tabIndex={-1}
                type="button"
                onBlur={() =>
                  setHoveredRegionCode((current) =>
                    current === region.regionCode ? null : current,
                  )
                }
                onClick={(event) => {
                  if (event.detail !== 0) return;
                  event.stopPropagation();
                  select({ kind: "region", regionCode: region.regionCode });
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
                  className={`relative block overflow-hidden rounded-[2px] transition-shadow ${
                    highlighted
                      ? "ring-2 ring-primary ring-offset-2 ring-offset-content1"
                      : "ring-1 ring-black/15 dark:ring-white/20"
                  } group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-content1`}
                  style={{
                    width: flagSize.width,
                    height: flagSize.height,
                  }}
                >
                  <img
                    alt=""
                    className="block h-full w-full object-cover"
                    data-globe-flag-image={region.regionCode}
                    draggable={false}
                    src={flagUrl}
                  />
                  {region.hasOffline && (
                    <span
                      aria-hidden="true"
                      className="absolute right-0 top-0 h-1.5 w-1.5 -translate-y-1/2 translate-x-1/2 rounded-full bg-danger ring-1 ring-content1"
                    />
                  )}
                </span>
              </button>
            );
          })}
          {model.lines
            .filter((line) => !line.isLoop)
            .map((line) => {
              const fromName = regionName(line.from);
              const toName = regionName(line.to);
              const pressed =
                selection?.kind === "line" &&
                selection.from === line.from &&
                selection.to === line.to;
              const summary = globeLineSummary(line, selection);
              const summaryText = formatGlobeLineSummary(summary);
              const active =
                !selection ||
                pressed ||
                (selection.kind !== "line" &&
                  line.members.some((member) =>
                    segmentMatchesSelection(member, selection),
                  ));

              return (
                <button
                  key={line.key}
                  ref={(el) => {
                    if (el) lineButtonsRef.current.set(line.key, el);
                    else lineButtonsRef.current.delete(line.key);
                  }}
                  aria-label={t(
                    "选择线路 {from} 到 {to}，{summary}，{count} 条规则{paused}{offline}",
                    {
                      from: fromName,
                      to: toName,
                      summary: summaryText,
                      count: line.members.length,
                      paused: line.paused ? `，${t("暂停")}` : "",
                      offline: line.offline ? `，${t("离线")}` : "",
                    },
                  )}
                  aria-pressed={pressed}
                  className={`pointer-events-none absolute left-0 top-0 hidden h-5 max-w-[9rem] items-center gap-0.5 whitespace-nowrap rounded-md border px-1.5 text-[0.6rem] tabular-nums shadow-sm transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex ${
                    pressed
                      ? "border-primary bg-primary/15 font-medium text-foreground"
                      : "border-divider bg-content1/90 text-default-700"
                  } ${active ? "opacity-100" : "opacity-35"}`}
                  data-globe-button="line"
                  data-globe-line={line.key}
                  data-globe-line-latency={summaryText}
                  data-globe-line-results={summary.independentCount}
                  data-globe-line-rules={line.members.length}
                  style={{
                    transform: "translate(-9999px, -9999px)",
                    visibility: "hidden",
                  }}
                  tabIndex={-1}
                  type="button"
                  onClick={(event) => {
                    if (event.detail !== 0) return;
                    event.stopPropagation();
                    select({ kind: "line", from: line.from, to: line.to });
                  }}
                >
                  <span className="truncate">{summaryText}</span>
                </button>
              );
            })}
        </div>
        {hoveredRegion && !mobile && (
          <div
            ref={tooltipRef}
            className="pointer-events-none absolute left-0 top-0 z-30 whitespace-nowrap rounded-md border border-divider bg-content1 px-1.5 py-0.5 text-[0.65rem] text-foreground shadow-sm"
            data-testid="globe-region-tooltip"
            style={{
              visibility: "hidden",
              opacity: 0,
              transform: "translate(-9999px, -9999px)",
            }}
          >
            {hoveredRegion.name}
          </div>
        )}
        <div className="pointer-events-none absolute bottom-2 left-3 z-10 text-[0.65rem] text-muted-data">
          {t("拖动旋转 · 点击旗帜或线路筛选")}
        </div>
        <button
          aria-label={t("复位视角")}
          className="absolute right-2 top-2 z-20 inline-flex h-7 items-center gap-1 rounded-md border border-divider bg-content1/90 px-2 text-[0.7rem] text-default-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-default-100"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            resetView();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          ↺ {t("复位")}
        </button>
      </div>

      <aside
        className="max-h-[270px] space-y-2 overflow-auto border-t border-divider p-3 text-xs md:max-h-[380px] md:border-l md:border-t-0"
        data-testid="globe-details"
      >
        <label className="block">
          <span className="sr-only">{t("地图选择")}</span>
          <select
            aria-label={t("选择地区或线路")}
            className="h-8 w-full rounded-md border border-input bg-content1 px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={selectionSelectValue(selection)}
            onChange={(event) => {
              const next = parseSelectValue(event.target.value);

              onSelectionChange(next);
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
          </select>
        </label>

        {!selection && (
          <p className="text-muted-data">
            {t(
              "拖动旋转 · 点击节点或线路筛选；键盘方向键也可旋转，Home 复位。",
            )}
          </p>
        )}

        {selectedRegion && (
          <div className="space-y-1.5" data-testid="globe-region-details">
            <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
              <CountryFlag code={selectedRegion.regionCode} />
              <span>{selectedRegion.name}</span>
              <span className="font-normal text-muted-data">
                ·{" "}
                {[
                  selectedRegion.servers.length > 0
                    ? t("{count} 台服务器", {
                        count: selectedRegion.servers.length,
                      })
                    : null,
                  selectedRegion.externalNodes.length > 0
                    ? t("{count} 个外部节点", {
                        count: selectedRegion.externalNodes.length,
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
            {selectedRegion.servers.length > 0 && (
              <div className="space-y-1">
                <div className="text-[0.65rem] font-medium text-muted-data">
                  {t("服务器")}
                </div>
                {selectedRegion.servers.map(serverButton)}
              </div>
            )}
            {selectedRegion.externalNodes.length > 0 && (
              <div className="space-y-1">
                <div className="text-[0.65rem] font-medium text-muted-data">
                  {t("外部节点")}
                </div>
                {selectedRegion.externalNodes.map((node) =>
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
    </div>
  );
}
