import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const markersLayer = read("./map-markers-layer.tsx");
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
