import type { GlobeModel, GlobeSelection } from "./model.ts";

import { useEffect, useMemo, useState } from "react";

import { isGlobeSelectionValid, resolveGlobeSelection } from "./model.ts";

import { getUserId } from "@/utils/session";

/** Shared map selection lifecycle: account reset, validity cleanup, resolution. */
export function useGlobeSelection(model: GlobeModel, ready = true) {
  const tokenUserId = getUserId();
  const [rawSelection, setGlobeSelection] = useState<GlobeSelection | null>(
    null,
  );

  useEffect(() => {
    setGlobeSelection(null);
  }, [tokenUserId]);

  useEffect(() => {
    if (!ready || !rawSelection) return;
    if (!isGlobeSelectionValid(model, rawSelection)) {
      setGlobeSelection(null);
    }
  }, [model, rawSelection, ready]);

  const globeSelection = useMemo(
    () => resolveGlobeSelection(model, rawSelection),
    [model, rawSelection],
  );

  return { globeSelection, setGlobeSelection };
}
