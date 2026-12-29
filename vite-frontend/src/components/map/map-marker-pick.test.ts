import type { GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { buildGlobeModel, toggleGlobeSelection } from "../globe/model.ts";

import { buildMapRoutes } from "./map-route-geometry.ts";
import {
  computeMapMarkerLayout,
  mapMarkerSelection,
  markerButtonTransform,
  markerScreenCenter,
  pickNearestMarker,
} from "./map-marker-layout.ts";
import { MAP_HEIGHT, MAP_WIDTH, pointToPercent } from "./projection.ts";

function buildModel(codes: string[]) {
  const servers: GlobeServerInput[] = codes.map((code, index) => ({
    id: index + 1,
    name: `${code}-01`,
    status: 1,
    countryCode: code,
  }));

  return buildGlobeModel({ servers });
}

function centerOf(
  layout: ReturnType<typeof computeMapMarkerLayout>,
  code: string,
  stage: { left: number; top: number; width: number; height: number },
  view: { zoom: number; x: number; y: number },
) {
  const marker = layout.markers.find((item) => item.regionCode === code);

  assert.ok(marker, code);

  return markerScreenCenter(marker.point, stage, view);
}

function toward(
  from: { clientX: number; clientY: number },
  to: { clientX: number; clientY: number },
  distance: number,
) {
  const length = Math.hypot(
    to.clientX - from.clientX,
    to.clientY - from.clientY,
  );

  assert.ok(length > 0);
  const ratio = distance / length;

  return {
    clientX: from.clientX + (to.clientX - from.clientX) * ratio,
    clientY: from.clientY + (to.clientY - from.clientY) * ratio,
  };
}

const EAST_ASIA = ["HK", "MO", "TW", "JP", "KR"];
const SOUTHEAST_ASIA = ["SG", "MY"];

test("dense adjacent East Asia markers pick their own center even with overlapping hit circles", () => {
  const layout = computeMapMarkerLayout(buildModel(EAST_ASIA));
  const stage = { left: 12, top: 30, width: 350, height: 220 };
  const view = { zoom: 1, x: 0, y: 0 };

  for (const code of EAST_ASIA) {
    const center = centerOf(layout, code, stage, view);
    const picked = pickNearestMarker(center, layout.markers, stage, view);

    assert.deepEqual(picked, { kind: "region", regionCode: code });
  }
});

test("Singapore and Malaysia resolve to the closer screen center at default zoom", () => {
  const layout = computeMapMarkerLayout(buildModel(SOUTHEAST_ASIA));
  const stage = { left: 0, top: 0, width: 350, height: 220 };
  const view = { zoom: 1, x: 0, y: 0 };
  const sg = centerOf(layout, "SG", stage, view);
  const my = centerOf(layout, "MY", stage, view);

  assert.ok(
    Math.hypot(sg.clientX - my.clientX, sg.clientY - my.clientY) > 4,
    "adjacent dots should have distinct screen centers",
  );

  assert.deepEqual(
    pickNearestMarker(toward(sg, my, 2), layout.markers, stage, view),
    { kind: "region", regionCode: "SG" },
  );
  assert.deepEqual(
    pickNearestMarker(toward(my, sg, 2), layout.markers, stage, view),
    { kind: "region", regionCode: "MY" },
  );
});

test("zoomed and panned picks follow scaled marker centers", () => {
  const layout = computeMapMarkerLayout(buildModel(SOUTHEAST_ASIA));
  const stage = { left: 0, top: 0, width: 350, height: 220 };
  const view = { zoom: 3, x: -300, y: -250 };
  const sg = centerOf(layout, "SG", stage, view);
  const my = centerOf(layout, "MY", stage, view);

  assert.ok(sg.clientX > 0 && sg.clientX < stage.width);
  assert.ok(sg.clientY > 0 && sg.clientY < stage.height);

  assert.deepEqual(
    pickNearestMarker(toward(sg, my, 3), layout.markers, stage, view),
    { kind: "region", regionCode: "SG" },
  );
  assert.deepEqual(
    pickNearestMarker(toward(my, sg, 3), layout.markers, stage, view),
    { kind: "region", regionCode: "MY" },
  );

  // Hong Kong and Macau are geographically close; at zoom 4 exact centers
  // still stay independently selectable even though screen distance is small.
  const overlapLayout = computeMapMarkerLayout(buildModel(EAST_ASIA));
  const zoomed = { zoom: 4, x: -450, y: -280 };

  for (const code of ["HK", "MO"]) {
    const center = centerOf(overlapLayout, code, stage, zoomed);

    assert.deepEqual(
      pickNearestMarker(center, overlapLayout.markers, stage, zoomed),
      { kind: "region", regionCode: code },
    );
  }
});

test("equidistant tie picks one stable region regardless of marker order", () => {
  const layout = computeMapMarkerLayout(buildModel(SOUTHEAST_ASIA));
  const stage = { left: 0, top: 0, width: 350, height: 220 };
  const view = { zoom: 1, x: 0, y: 0 };
  const sg = centerOf(layout, "SG", stage, view);
  const my = centerOf(layout, "MY", stage, view);
  const midpoint = {
    clientX: (sg.clientX + my.clientX) / 2,
    clientY: (sg.clientY + my.clientY) / 2,
  };

  const forward = pickNearestMarker(midpoint, layout.markers, stage, view);
  const reversed = pickNearestMarker(
    midpoint,
    [...layout.markers].reverse(),
    stage,
    view,
  );

  assert.ok(forward);
  assert.deepEqual(reversed, forward);
  assert.deepEqual(forward, { kind: "region", regionCode: "MY" });
});

test("no markers yields no selection", () => {
  const stage = { left: 0, top: 0, width: 350, height: 220 };

  assert.equal(
    pickNearestMarker({ clientX: 10, clientY: 10 }, [], stage, {
      zoom: 1,
      x: 0,
      y: 0,
    }),
    null,
  );
});

test("list selection stays exact for overlapping regions", () => {
  const model = buildModel([...EAST_ASIA, ...SOUTHEAST_ASIA]);
  const layout = computeMapMarkerLayout(model);

  for (const marker of layout.markers) {
    const exact = mapMarkerSelection(marker.type, marker.regionCode);

    assert.deepEqual(exact, {
      kind: "region",
      regionCode: marker.regionCode,
    });
    assert.deepEqual(toggleGlobeSelection(null, exact), exact);
  }
});

test("marker percent anchors and inverse-scale button keep the dot center on the anchor", () => {
  const stage = { left: 24, top: 40, width: 350, height: 220 };
  const layout = computeMapMarkerLayout(buildModel(SOUTHEAST_ASIA));
  const sg = layout.markers.find((marker) => marker.regionCode === "SG");

  assert.ok(sg);
  const percent = pointToPercent(sg.point);
  const localX = (Number.parseFloat(percent.left) / 100) * stage.width;
  const localY = (Number.parseFloat(percent.top) / 100) * stage.height;
  const zoom = 3;
  const view = { zoom, x: -280, y: -220 };

  // Simulate CSS: parent translates/scales around top-left; the 44px button
  // starts at the wrapper origin and uses translate(-50%,-50%) scale(1/zoom)
  // around its own center.
  const parentX = stage.left + view.x + zoom * localX;
  const parentY = stage.top + view.y + zoom * localY;
  const buttonSize = 44;
  const originX = buttonSize / 2;
  const inverse = 1 / zoom;
  const centerLocal = buttonSize / 2;
  const centerAfterOwnTransform =
    originX + (centerLocal - originX) * inverse - buttonSize / 2;
  const screenX = parentX + zoom * centerAfterOwnTransform;
  const screenY = parentY + zoom * centerAfterOwnTransform;

  assert.equal(originX, buttonSize / 2);

  const anchor = markerScreenCenter(sg.point, stage, view);

  assert.equal(percent.left, `${(sg.point.x / MAP_WIDTH) * 100}%`);
  assert.equal(percent.top, `${(sg.point.y / MAP_HEIGHT) * 100}%`);
  assert.ok(Math.abs(screenX - anchor.clientX) < 1e-9);
  assert.ok(Math.abs(screenY - anchor.clientY) < 1e-9);
  assert.equal(
    markerButtonTransform(zoom),
    "translate(-50%, -50%) scale(0.3333333333333333)",
  );
  assert.equal(markerButtonTransform(1), "translate(-50%, -50%) scale(1)");
});

test("route endpoints share the same anchor and screen center as region dots", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "SG-01", status: 1, countryCode: "SG" },
      { id: 2, name: "MY-01", status: 1, countryCode: "MY" },
    ],
    segments: [
      {
        id: "sg-my",
        forwardId: 1,
        forwardName: "rule-1",
        entry: { id: "entry", nodeId: 1 },
        target: { nodeId: 2 },
      },
    ],
  });
  const layout = computeMapMarkerLayout(model);
  const [route] = buildMapRoutes(model);

  assert.ok(route);
  const stage = { left: 0, top: 0, width: 350, height: 220 };
  const view = { zoom: 2.5, x: -180, y: -140 };
  const sg = layout.markers.find((marker) => marker.regionCode === "SG");

  assert.ok(sg);
  assert.deepEqual(route.fromPoint, sg.anchor);
  assert.deepEqual(
    markerScreenCenter(route.fromPoint, stage, view),
    markerScreenCenter(sg.anchor, stage, view),
  );
  assert.deepEqual(
    route.polylines[0][0],
    sg.anchor,
    "first route point stays on the fixed region anchor",
  );
});

test("component wiring keeps nearest picking, inverse-scale anchor and touch scroll contract", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), "utf8");
  const mapView = read("./map-view.tsx");
  const markersLayer = read("./map-markers-layer.tsx");
  const viewport = read("./use-map-viewport.ts");

  assert.match(mapView, /pickNearestMarker/);
  assert.doesNotMatch(mapView, /querySelectorAll<HTMLElement>\(/);
  assert.match(mapView, /markerLayout\.markers/);
  assert.match(mapView, /getBoundingClientRect\(\)/);
  assert.match(markersLayer, /markerButtonTransform\(zoom\)/);
  assert.doesNotMatch(markersLayer, /scale\(\$\{1 \/ zoom\}\)/);
  assert.match(viewport, /touchActionForView\(view\)/);
  assert.match(viewport, /pinchViewport|dragViewport/);
  // Gesture end suppresses clicks only when the pointer moved.
  assert.match(viewport, /clickSuppressDeadline\(/);
});
