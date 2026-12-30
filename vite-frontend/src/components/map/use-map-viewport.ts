import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";

import { useCallback, useRef, useState } from "react";

export interface MapViewport {
  zoom: number;
  x: number;
  y: number;
}

export const MAP_HOME_VIEWPORT: MapViewport = { zoom: 1, x: 0, y: 0 };
export const MAP_MAX_ZOOM = 4;

const DRAG_THRESHOLD = 4;
const CLICK_SUPPRESS_MS = 250;

interface Point {
  x: number;
  y: number;
}

interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface GestureState {
  pointers: Map<number, Point>;
  startView: MapViewport;
  startPoint: Point | null;
  pinch: { startDistance: number; startMid: Point } | null;
  rect: StageRect | null;
  moved: boolean;
  captured: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function clampViewport(
  view: MapViewport,
  width: number,
  height: number,
): MapViewport {
  const zoom = clamp(view.zoom, MAP_HOME_VIEWPORT.zoom, MAP_MAX_ZOOM);

  if (width <= 0 || height <= 0) return { ...view, zoom };
  if (zoom <= MAP_HOME_VIEWPORT.zoom) return MAP_HOME_VIEWPORT;

  const minX = width * (1 - zoom);
  const minY = height * (1 - zoom);

  return {
    zoom,
    x: clamp(view.x, minX, 0),
    y: clamp(view.y, minY, 0),
  };
}

export function viewportTransform(view: MapViewport): string {
  return `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
}

/** Anchor the pinch midpoint in map coordinates under the current midpoint. */
export function pinchViewport(
  startView: MapViewport,
  startMid: Point,
  currentMid: Point,
  nextZoom: number,
): MapViewport {
  const zoom = clamp(nextZoom, MAP_HOME_VIEWPORT.zoom, MAP_MAX_ZOOM);
  const scale = zoom / startView.zoom;

  return {
    zoom,
    x: currentMid.x - (startMid.x - startView.x) * scale,
    y: currentMid.y - (startMid.y - startView.y) * scale,
  };
}

export function dragViewport(
  startView: MapViewport,
  dx: number,
  dy: number,
): MapViewport {
  return {
    zoom: startView.zoom,
    x: startView.x + dx,
    y: startView.y + dy,
  };
}

export function dragExceededThreshold(start: Point, current: Point): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) >= DRAG_THRESHOLD;
}

/** Gesture end suppresses the synthetic click only when the pointer moved. */
export function clickSuppressDeadline(moved: boolean, now: number): number {
  return moved ? now + CLICK_SUPPRESS_MS : 0;
}

export function isClickSuppressed(now: number, deadline: number): boolean {
  return now < deadline;
}

export function touchActionForView(view: MapViewport): "none" | "pan-y" {
  return view.zoom > MAP_HOME_VIEWPORT.zoom ? "none" : "pan-y";
}

/**
 * Viewport seam for the shared 2D map. All layers stay inside one transformed
 * coordinate stage so markers, routes and hit targets move together.
 */
export function useMapViewport() {
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<MapViewport>(MAP_HOME_VIEWPORT);
  const viewRef = useRef(view);
  const gestureRef = useRef<GestureState | null>(null);
  const suppressClickUntilRef = useRef(0);

  viewRef.current = view;

  const applyView = useCallback(
    (next: MapViewport, cachedRect?: StageRect | null) => {
      const rect =
        cachedRect ?? stageRef.current?.getBoundingClientRect() ?? null;
      const clamped = rect
        ? clampViewport(next, rect.width, rect.height)
        : next;

      viewRef.current = clamped;
      setView(clamped);
    },
    [],
  );

  const reset = useCallback(() => {
    viewRef.current = MAP_HOME_VIEWPORT;
    setView(MAP_HOME_VIEWPORT);
  }, []);

  const capturePointer = useCallback((pointerId: number) => {
    try {
      stageRef.current?.setPointerCapture(pointerId);
    } catch {
      // The pointer may already have been released; the next event ends it.
    }
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const current = gestureRef.current;
      const point = { x: event.clientX, y: event.clientY };

      if (!current) {
        suppressClickUntilRef.current = 0;
        const rect = stageRef.current?.getBoundingClientRect();

        gestureRef.current = {
          pointers: new Map([[event.pointerId, point]]),
          startView: viewRef.current,
          startPoint: point,
          pinch: null,
          rect: rect
            ? {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
              }
            : null,
          moved: false,
          captured: false,
        };

        return;
      }

      current.pointers.set(event.pointerId, point);
      if (current.pointers.size !== 2) return;

      const [first, second] = Array.from(current.pointers.values());
      const rect = stageRef.current?.getBoundingClientRect();

      if (rect) {
        current.rect = {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        };
      }
      const mid = midpoint(first, second);

      current.startView = viewRef.current;
      current.startPoint = null;
      current.pinch = {
        startDistance: Math.max(distance(first, second), 1),
        startMid: rect ? { x: mid.x - rect.left, y: mid.y - rect.top } : mid,
      };
      current.moved = true;
      for (const pointerId of current.pointers.keys()) {
        capturePointer(pointerId);
      }
      current.captured = true;
    },
    [capturePointer],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;

      if (!gesture || !gesture.pointers.has(event.pointerId)) return;
      gesture.pointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });

      if (gesture.pointers.size >= 2) {
        const pinch = gesture.pinch;

        if (!pinch) return;
        const [first, second] = Array.from(gesture.pointers.values());
        const currentMid = midpoint(first, second);
        const rect = gesture.rect;
        const currentMidLocal = rect
          ? {
              x: currentMid.x - rect.left,
              y: currentMid.y - rect.top,
            }
          : currentMid;

        applyView(
          pinchViewport(
            gesture.startView,
            pinch.startMid,
            currentMidLocal,
            gesture.startView.zoom *
              (distance(first, second) / pinch.startDistance),
          ),
          gesture.rect,
        );

        return;
      }

      if (!gesture.startPoint) return;
      const dx = event.clientX - gesture.startPoint.x;
      const dy = event.clientY - gesture.startPoint.y;

      if (
        !gesture.moved &&
        !dragExceededThreshold(gesture.startPoint, {
          x: event.clientX,
          y: event.clientY,
        })
      ) {
        return;
      }
      gesture.moved = true;
      if (gesture.startView.zoom > MAP_HOME_VIEWPORT.zoom) {
        if (!gesture.captured) {
          capturePointer(event.pointerId);
          gesture.captured = true;
        }
        applyView(dragViewport(gesture.startView, dx, dy), gesture.rect);
      }
    },
    [applyView, capturePointer],
  );

  const finishPointer = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;

      if (!gesture || !gesture.pointers.has(event.pointerId)) return;
      gesture.pointers.delete(event.pointerId);

      if (gesture.pointers.size === 0) {
        suppressClickUntilRef.current = clickSuppressDeadline(
          gesture.moved,
          performance.now(),
        );
        gestureRef.current = null;

        return;
      }

      if (gesture.pointers.size === 1) {
        const [remaining] = Array.from(gesture.pointers.values());

        gesture.startView = viewRef.current;
        gesture.startPoint = { ...remaining };
        gesture.pinch = null;
        gesture.captured = false;
      }
    },
    [],
  );

  const handleClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (
        !isClickSuppressed(performance.now(), suppressClickUntilRef.current)
      ) {
        return;
      }
      suppressClickUntilRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );

  const transform = viewportTransform(view);

  return {
    view,
    transform,
    reset,
    stageRef,
    stageHandlers: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: finishPointer,
      onPointerCancel: finishPointer,
      onClickCapture: handleClickCapture,
    },
    touchAction: touchActionForView(view),
  };
}
