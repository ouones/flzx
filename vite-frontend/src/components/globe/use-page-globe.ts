import type { GlobeModel, GlobeSelection } from "./model.ts";

import { useEffect, useMemo, useState } from "react";

import {
  buildGlobeModel,
  isGlobeSelectionValid,
  resolveGlobeSelection,
} from "./model.ts";

import { useNetworkSnapshot } from "@/hooks/use-network-snapshot";
import { getRoleId, getUserId } from "@/utils/session";

/** Shared snapshot-backed globe model, selection and account reset. */
export function usePageGlobe() {
  const { snapshot: networkSnapshot } = useNetworkSnapshot();
  const tokenUserId = getUserId();
  const tokenRoleId = getRoleId();
  const [globeSelection, setGlobeSelection] = useState<GlobeSelection | null>(
    null,
  );
  const globeModel = useMemo<GlobeModel>(
    () =>
      buildGlobeModel({
        servers: (networkSnapshot?.nodes ?? []).map((node) => ({
          id: node.id,
          name: node.name,
          status: node.status,
          countryCode: node.countryCode,
          countrySource: node.countrySource,
        })),
        externalNodes: networkSnapshot?.externalNodes ?? [],
        segments: networkSnapshot?.segments ?? [],
        results: networkSnapshot?.results ?? {},
      }),
    [networkSnapshot],
  );

  useEffect(() => {
    setGlobeSelection(null);
  }, [tokenUserId, tokenRoleId]);

  useEffect(() => {
    if (!globeSelection || !networkSnapshot) return;
    if (!isGlobeSelectionValid(globeModel, globeSelection)) {
      setGlobeSelection(null);
    }
  }, [globeModel, globeSelection, networkSnapshot]);

  const effectiveSelection = useMemo(
    () => resolveGlobeSelection(globeModel, globeSelection),
    [globeModel, globeSelection],
  );

  return {
    networkSnapshot,
    globeModel,
    globeSelection: effectiveSelection,
    setGlobeSelection,
  };
}
