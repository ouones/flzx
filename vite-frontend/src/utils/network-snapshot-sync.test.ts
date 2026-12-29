import assert from "node:assert/strict";
import test from "node:test";

import {
  snapshotNeedsSyncForAnyNode,
  snapshotNeedsSyncForAnyTunnel,
  snapshotNeedsSyncForNode,
  snapshotReferencesNode,
  snapshotReferencesTunnel,
  syncForwardSnapshotAfterMutation,
} from "./network-snapshot-sync.ts";

const snapshot = {
  scope: "visible" as const,
  nodes: [
    { id: 1, name: "HK-01", status: 1 },
    { id: 2, name: "US-01", status: 1 },
  ],
  segments: [
    {
      id: "seg-1",
      forwardId: 10,
      tunnelId: 7,
      entry: { nodeId: 1 },
      target: { nodeId: 2 },
    },
  ],
};

test("P1 node snapshot sync only triggers when the node is actually referenced", () => {
  assert.equal(snapshotReferencesNode(snapshot, 1), true);
  assert.equal(snapshotReferencesNode(snapshot, 2), true);
  assert.equal(snapshotReferencesNode(snapshot, 99), false);
  assert.equal(snapshotReferencesNode(null, 1), false);
  assert.equal(snapshotNeedsSyncForNode(snapshot, 99), false);
  assert.equal(snapshotNeedsSyncForNode(snapshot, 99, true), false);
  assert.equal(
    snapshotNeedsSyncForNode({ ...snapshot, scope: "full" }, 99, true),
    true,
  );
  assert.equal(snapshotNeedsSyncForAnyNode(snapshot, [9, 99, 2]), true);
  assert.equal(snapshotNeedsSyncForAnyNode(snapshot, [9, 99]), false);
});

test("P1 tunnel snapshot sync only triggers when segments use that tunnel", () => {
  assert.equal(snapshotReferencesTunnel(snapshot, 7), true);
  assert.equal(snapshotReferencesTunnel(snapshot, 8), false);
  assert.equal(snapshotReferencesTunnel(null, 7), false);
  assert.equal(snapshotNeedsSyncForAnyTunnel(snapshot, [8, 9]), false);
  assert.equal(snapshotNeedsSyncForAnyTunnel(snapshot, [8, 7]), true);
});

test("D1 single-forward delete and toggle sync the snapshot once only on success", () => {
  let reloads = 0;
  const reloadSnapshot = () => {
    reloads += 1;
  };

  syncForwardSnapshotAfterMutation("success", reloadSnapshot);
  assert.equal(reloads, 1);

  syncForwardSnapshotAfterMutation("failure", reloadSnapshot);
  syncForwardSnapshotAfterMutation("cancelled", reloadSnapshot);
  assert.equal(reloads, 1);
});
