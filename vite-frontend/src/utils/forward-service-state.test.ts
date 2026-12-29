import assert from "node:assert/strict";
import test from "node:test";

import {
  applyForwardServiceToggleState,
  applyForwardServiceToggleSuccess,
} from "./forward-service-state.ts";

const rows = [
  { id: 1, status: 1, serviceRunning: true },
  { id: 2, status: 1, serviceRunning: true },
];

test("service toggle success restores the optimistic toggle after a stale poll", () => {
  // A poll returned the old running state while the toggle request was in flight.
  const stale = applyForwardServiceToggleState(rows, 2, true);
  const resumed = applyForwardServiceToggleSuccess(stale, 2, true);

  assert.deepEqual(resumed, [
    { id: 1, status: 1, serviceRunning: true },
    { id: 2, status: 1, serviceRunning: true },
  ]);

  const paused = applyForwardServiceToggleSuccess(rows, 2, false);

  assert.deepEqual(paused[1], {
    id: 2,
    status: 0,
    serviceRunning: false,
  });
});
