import assert from "node:assert/strict";
import test from "node:test";

import {
  clampViewport,
  MAP_HOME_VIEWPORT,
  MAP_MAX_ZOOM,
  clickSuppressDeadline,
  dragExceededThreshold,
  dragViewport,
  isClickSuppressed,
  pinchViewport,
  touchActionForView,
  viewportTransform,
} from "./use-map-viewport.ts";

const stage = { width: 350, height: 220 };

test("viewport transform translates in screen pixels and scales from top-left", () => {
  const view = { zoom: 2, x: -120, y: -80 };
  const transform = viewportTransform(view);

  assert.equal(transform, "translate(-120px, -80px) scale(2)");
  // CSS applies scale first then translate: screen = x + zoom * local.
  const local = { x: 100, y: 50 };
  const screenX = view.x + view.zoom * local.x;
  const screenY = view.y + view.zoom * local.y;

  assert.equal(screenX, 80);
  assert.equal(screenY, 20);
  assert.equal(
    viewportTransform(MAP_HOME_VIEWPORT),
    "translate(0px, 0px) scale(1)",
  );
});

test("pinch keeps the anchor under the start midpoint on the current midpoint", () => {
  const startView = { zoom: 2, x: -100, y: -80 };
  const startMid = { x: 120, y: 80 };
  const currentMid = { x: 140, y: 95 };
  const next = pinchViewport(startView, startMid, currentMid, 3);
  const anchorLocal = {
    x: (startMid.x - startView.x) / startView.zoom,
    y: (startMid.y - startView.y) / startView.zoom,
  };

  assert.equal(next.zoom, 3);
  assert.ok(Math.abs(next.x + next.zoom * anchorLocal.x - currentMid.x) < 1e-9);
  assert.ok(Math.abs(next.y + next.zoom * anchorLocal.y - currentMid.y) < 1e-9);
});

test("pinch clamps zoom between home and max zoom", () => {
  const startView = MAP_HOME_VIEWPORT;
  const mid = { x: 175, y: 110 };
  const tooFar = pinchViewport(startView, mid, mid, 12);

  assert.equal(tooFar.zoom, MAP_MAX_ZOOM);
  const tooClose = pinchViewport({ zoom: 2, x: -20, y: -20 }, mid, mid, 0.1);

  assert.equal(tooClose.zoom, MAP_HOME_VIEWPORT.zoom);
});

test("drag pans by screen delta at the current zoom without changing marker scale", () => {
  const startView = { zoom: 2.5, x: -200, y: -120 };
  const next = dragViewport(startView, -30, 15);

  assert.deepEqual(next, { zoom: 2.5, x: -230, y: -105 });
});

test("clamping keeps panning inside the stage and resets at zoom 1", () => {
  const clamped = clampThroughApply({ zoom: 2, x: 20, y: -999 }, stage);

  assert.ok(clamped.x <= 0 && clamped.x >= stage.width * (1 - 2));
  assert.ok(clamped.y <= 0 && clamped.y >= stage.height * (1 - 2));
  assert.deepEqual(
    clampThroughApply({ zoom: 0.5, x: -10, y: -10 }, stage),
    MAP_HOME_VIEWPORT,
  );
  assert.equal(
    clampThroughApply({ zoom: 9, x: -10, y: -10 }, stage).zoom,
    MAP_MAX_ZOOM,
  );
});

function clampThroughApply(
  view: { zoom: number; x: number; y: number },
  size: { width: number; height: number },
) {
  return clampViewport(view, size.width, size.height);
}

test("page scroll stays available at home and zoom locks the stage", () => {
  assert.equal(touchActionForView(MAP_HOME_VIEWPORT), "pan-y");
  assert.equal(touchActionForView({ zoom: 1.5, x: -10, y: -10 }), "none");
});

test("drag threshold rejects tap jitter and suppresses clicks only after movement", () => {
  assert.equal(
    dragExceededThreshold({ x: 10, y: 10 }, { x: 12, y: 11 }),
    false,
  );
  assert.equal(dragExceededThreshold({ x: 10, y: 10 }, { x: 15, y: 10 }), true);

  const tapDeadline = clickSuppressDeadline(false, 1000);

  assert.equal(tapDeadline, 0);
  assert.equal(isClickSuppressed(1000, tapDeadline), false);

  const dragDeadline = clickSuppressDeadline(true, 1000);

  assert.equal(dragDeadline, 1250);
  assert.equal(isClickSuppressed(1100, dragDeadline), true);
  assert.equal(isClickSuppressed(1250, dragDeadline), false);
  assert.equal(isClickSuppressed(1400, dragDeadline), false);
});
