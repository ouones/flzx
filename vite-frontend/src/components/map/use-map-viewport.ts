import { useCallback, useState } from "react";

export interface MapViewport {
  zoom: number;
  x: number;
  y: number;
}

export const MAP_HOME_VIEWPORT: MapViewport = { zoom: 1, x: 0, y: 0 };

/**
 * Viewport seam for the map. Ticket #25 keeps the Pacific home view fixed;
 * ticket #28 extends this hook with zoom/pan/pinch without touching the
 * base-map, marker or route layers.
 */
export function useMapViewport() {
  const [view, setView] = useState<MapViewport>(MAP_HOME_VIEWPORT);
  const reset = useCallback(() => setView(MAP_HOME_VIEWPORT), []);
  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;

  return {
    view,
    transform,
    isHome:
      view.x === MAP_HOME_VIEWPORT.x &&
      view.y === MAP_HOME_VIEWPORT.y &&
      view.zoom === MAP_HOME_VIEWPORT.zoom,
    reset,
  };
}
