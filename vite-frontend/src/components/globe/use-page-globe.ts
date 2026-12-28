import type { GlobeModel, GlobeSelection } from "./model.ts";

import { useEffect, useMemo, useState } from "react";

import { buildGlobeModel } from "./model.ts";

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
    const valid =
      globeSelection.kind === "region"
        ? globeModel.regions.some(
            (region) => region.regionCode === globeSelection.regionCode,
          )
        : globeSelection.kind === "server"
          ? globeModel.servers.some(
              (server) => server.id === globeSelection.serverId,
            )
          : globeSelection.kind === "line"
            ? globeModel.lines.some(
                (line) =>
                  line.from === globeSelection.from &&
                  line.to === globeSelection.to,
              )
            : globeModel.unlocatedServers.length > 0;

    if (!valid) setGlobeSelection(null);
  }, [globeModel, globeSelection, networkSnapshot]);

  return {
    networkSnapshot,
    globeModel,
    globeSelection,
    setGlobeSelection,
  };
}
