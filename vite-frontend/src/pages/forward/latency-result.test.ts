import type {
  NetworkSegmentApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";

import assert from "node:assert/strict";
import test from "node:test";

import {
  isLatencyResultExpired,
  nextSnapshotExpiryAt,
  normalizeLatencyResultExpiry,
  normalizeSnapshotExpiry,
} from "./latency-result.ts";
import { resolveSegmentDisplay } from "./path-view.ts";

test("expired latency results drop numeric values at their expiry timestamp", () => {
  const ok = {
    status: "ok",
    latencyMs: 42,
    checkedAt: 1000,
    expiresAt: 2000,
  };

  assert.equal(isLatencyResultExpired(ok, 1999), false);
  assert.deepEqual(normalizeLatencyResultExpiry(ok, 1999), ok);
  const expired = normalizeLatencyResultExpiry(ok, 2000);

  assert.equal(expired.status, "expired");
  assert.equal(expired.latencyMs, null);
  assert.equal(isLatencyResultExpired(ok, 2000), true);
  assert.equal(
    isLatencyResultExpired({ ...ok, status: "paused" }, 5000),
    false,
  );
});

test("snapshot expiry normalization finds the next deadline and only rewrites expired rows", () => {
  const snapshot: NetworkSnapshotApiData = {
    revision: "rev",
    scope: "full",
    generatedAt: 1,
    nodes: [],
    segments: [],
    links: [],
    results: {
      fresh: { status: "ok", latencyMs: 12, checkedAt: 1000, expiresAt: 5000 },
      stale: {
        status: "failed",
        latencyMs: null,
        checkedAt: 1000,
        expiresAt: 2000,
      },
      paused: { status: "paused", latencyMs: null, expiresAt: 1500 },
    },
  };

  assert.equal(nextSnapshotExpiryAt(snapshot), 2000);
  const normalized = normalizeSnapshotExpiry(snapshot, 2000);

  assert.equal(normalized?.results.fresh.status, "ok");
  assert.equal(normalized?.results.stale.status, "expired");
  assert.equal(normalized?.results.stale.latencyMs, null);
  assert.equal(normalized?.results.paused.status, "paused");
});

test("path display expires a stale ok result even before polling", () => {
  const entry = {
    id: "f1-n1-p3000",
    forwardId: 1,
    nodeId: 1,
    nodeName: "HK-01",
    ip: "192.0.2.1",
    addresses: ["192.0.2.1"],
    port: 3000,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
  const segment: NetworkSegmentApiItem = {
    id: "seg-1",
    forwardId: 1,
    forwardName: "rule",
    tunnelId: 1,
    tunnelName: "tunnel",
    strategy: "round",
    status: 1,
    paused: false,
    entry,
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.8",
      raw: "198.51.100.8:443",
      ip: "198.51.100.8",
      port: 443,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
    resolvedCount: 1,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };

  const display = resolveSegmentDisplay(
    segment,
    { status: "ok", latencyMs: 36, checkedAt: 1, expiresAt: Date.now() - 1 },
    new Map(),
  );

  assert.equal(display.status, "expired");
  assert.equal(display.latencyText, "已过期");
});
