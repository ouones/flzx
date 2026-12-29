import type { GlobeModel } from "./model.ts";

import { useMemo } from "react";

import { buildGlobeModel } from "./model.ts";
import { useGlobeSelection } from "./use-globe-selection.ts";

import { useNetworkSnapshot } from "@/hooks/use-network-snapshot";

/** Shared snapshot-backed globe model, selection and account reset. */
export function usePageGlobe() {
  const { snapshot: networkSnapshot } = useNetworkSnapshot();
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
  const { globeSelection, setGlobeSelection } = useGlobeSelection(
    globeModel,
    Boolean(networkSnapshot),
  );

  return {
    networkSnapshot,
    globeModel,
    globeSelection,
    setGlobeSelection,
  };
}
