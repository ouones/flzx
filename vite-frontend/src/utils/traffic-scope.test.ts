import assert from "node:assert/strict";
import test from "node:test";

import {
  REAL_TRAFFIC_NOTE,
  formatTrafficFlow,
  summarizeTrafficSeries,
  trafficScopeNote,
  trafficScopeRequest,
} from "./traffic-scope.ts";

test("each traffic scope has an explicit metering explanation", () => {
  const notes = [
    trafficScopeNote("global"),
    trafficScopeNote("node"),
    trafficScopeNote("tunnel"),
    trafficScopeNote("forward"),
  ];

  assert.equal(new Set(notes).size, 4);
  assert.match(notes[0], /全局/);
  assert.match(notes[1], /服务器/);
  assert.match(notes[2], /隧道/);
  assert.match(notes[3], /规则/);
  assert.match(REAL_TRAFFIC_NOTE, /原始字节/);
  assert.doesNotMatch(REAL_TRAFFIC_NOTE, /倍率|结算/);
});

test("scope requests omit id for global and require positive id otherwise", () => {
  assert.deepEqual(trafficScopeRequest("global"), {});
  assert.deepEqual(trafficScopeRequest("node", 3), { scope: "node", id: 3 });
  assert.deepEqual(trafficScopeRequest("tunnel", 4), {
    scope: "tunnel",
    id: 4,
  });
  assert.throws(() => trafficScopeRequest("forward", 0));
  assert.throws(() => trafficScopeRequest("node", -1));
});

test("series totals sum upload and download separately", () => {
  const totals = summarizeTrafficSeries([
    { time: "10:00", inFlow: 100, outFlow: 200, flow: 300 },
    { time: "11:00", inFlow: 50, outFlow: 75, flow: 125 },
  ]);

  assert.deepEqual(totals, { inFlow: 150, outFlow: 275, flow: 425 });
});

test("traffic flow text shows upload and download directions", () => {
  assert.equal(formatTrafficFlow(1024, 2048), "↑ 1.00 KB ↓ 2.00 KB");
  assert.equal(formatTrafficFlow(0, 0), "↑ 0 B ↓ 0 B");
});
