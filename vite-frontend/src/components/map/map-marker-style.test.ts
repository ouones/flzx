import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const markersLayer = read("./map-markers-layer.tsx");
const sidePanel = read("./map-side-panel.tsx");
const mapView = read("./map-view.tsx");
const networkGlobe = read("../globe/network-globe.tsx");
const globalsCss = read("../../styles/globals.css");

test("map markers render one static dot with a static halo, not ripples or diamonds", () => {
  assert.match(markersLayer, /data-globe-marker-dot/);
  assert.match(markersLayer, /data-globe-marker-halo/);
  assert.match(markersLayer, /MAP_MARKER_TYPE_COLOR/);
  assert.doesNotMatch(markersLayer, /MANAGED_REGION_STATUS_TONE/);
  assert.doesNotMatch(
    markersLayer,
    /data-globe-marker-ring|map-ripple|map-ripple-ring/,
  );
  assert.doesNotMatch(
    markersLayer,
    /data-globe-external-diamond|rotate-45|markerLeaderLines|data-map-marker-leaders/,
  );
  assert.doesNotMatch(markersLayer, /animation/);
  assert.doesNotMatch(globalsCss, /@keyframes\s+map-ripple|\.map-ripple-ring/);
  assert.doesNotMatch(globalsCss, /\.map-marker-halo\s*\{[^}]*animation/);
  for (const variable of ["--map-marker-managed", "--map-marker-external"]) {
    assert.equal(
      globalsCss.split(variable).length - 1,
      2,
      `${variable} should be defined for light and dark themes`,
    );
  }
});

test("the overview legend uses marker type colors instead of online state tones", () => {
  assert.match(networkGlobe, /data-testid="globe-legend-dot"/);
  assert.match(networkGlobe, /data-testid="globe-legend-external"/);
  assert.match(networkGlobe, /MAP_MARKER_TYPE_COLOR/);
  assert.doesNotMatch(
    networkGlobe,
    /globe-legend-online|globe-legend-partial|globe-legend-offline/,
  );
  assert.doesNotMatch(networkGlobe, /全部在线|部分离线|全部离线/);
  assert.doesNotMatch(networkGlobe, /rotate-45 bg-warning/);
});

test("region lists, selector, cards and summary merge both node types", () => {
  assert.match(sidePanel, /globeRegionViews/);
  assert.match(sidePanel, /region:\$\{region\.regionCode\}/);
  assert.doesNotMatch(sidePanel, /marker:\$\{/);
  assert.doesNotMatch(
    sidePanel,
    /data-testid="globe-region-group-managed"|data-testid="globe-region-group-external"/,
  );
  assert.doesNotMatch(sidePanel, /服务器地区|外部节点地区/);
  assert.match(markersLayer, /globeRegionViews/);
  assert.match(markersLayer, /globe-card-server-status/);
  assert.match(markersLayer, /globe-card-external-ports/);
  assert.match(markersLayer, /renderRegionCard/);
  assert.doesNotMatch(markersLayer, /renderManagedCard|renderExternalCard/);
  assert.match(networkGlobe, /locatableRegionCount/);
  assert.match(networkGlobe, /uniqueExternalHostCount/);
  // Desktop keeps the list on the right; narrow screens stack it below.
  assert.match(mapView, /md:grid-cols-\[minmax\(0,1fr\)_17rem\]/);
  const stageIndex = mapView.indexOf("ref={stageRef}");
  const panelIndex = mapView.indexOf("<MapSidePanel");

  assert.ok(stageIndex > 0 && panelIndex > stageIndex);
});
