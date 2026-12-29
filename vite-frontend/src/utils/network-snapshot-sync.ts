interface SnapshotDependencyView {
  scope: string;
  nodes: ReadonlyArray<{ id: number }>;
  segments: ReadonlyArray<{
    tunnelId: number;
    entry?: { nodeId?: number };
    target?: { nodeId?: number | null };
  }>;
}

/** True when the loaded snapshot exposes this node or a segment touching it. */
export function snapshotReferencesNode(
  snapshot: SnapshotDependencyView | null | undefined,
  nodeId: number,
): boolean {
  if (!snapshot) return false;

  return (
    snapshot.nodes.some((node) => node.id === nodeId) ||
    snapshot.segments.some(
      (segment) =>
        segment.entry?.nodeId === nodeId || segment.target?.nodeId === nodeId,
    )
  );
}

/** True when a loaded snapshot contains at least one segment on this tunnel. */
export function snapshotReferencesTunnel(
  snapshot: SnapshotDependencyView | null | undefined,
  tunnelId: number,
): boolean {
  if (!snapshot) return false;

  return snapshot.segments.some((segment) => segment.tunnelId === tunnelId);
}

/**
 * A newly created node is only present in the admin's full-scope map; normal
 * users only see nodes referenced by their own visible rules.
 */
export function snapshotNeedsSyncForNode(
  snapshot: SnapshotDependencyView | null | undefined,
  nodeId: number,
  created = false,
): boolean {
  if (!snapshot) return false;
  if (created) return snapshot.scope === "full";

  return snapshotReferencesNode(snapshot, nodeId);
}

export function snapshotNeedsSyncForAnyNode(
  snapshot: SnapshotDependencyView | null | undefined,
  nodeIds: Iterable<number>,
): boolean {
  if (!snapshot) return false;

  for (const nodeId of nodeIds) {
    if (snapshotNeedsSyncForNode(snapshot, nodeId)) return true;
  }

  return false;
}

export function snapshotNeedsSyncForAnyTunnel(
  snapshot: SnapshotDependencyView | null | undefined,
  tunnelIds: Iterable<number>,
): boolean {
  if (!snapshot) return false;

  for (const tunnelId of tunnelIds) {
    if (snapshotReferencesTunnel(snapshot, tunnelId)) return true;
  }

  return false;
}

export type ForwardSnapshotMutationOutcome =
  | "success"
  | "failure"
  | "cancelled";

/**
 * Single-forward delete and service toggle reload the snapshot once only after
 * a confirmed success; failures and cancellations must not request it.
 */
export function syncForwardSnapshotAfterMutation(
  outcome: ForwardSnapshotMutationOutcome,
  reloadSnapshot: () => Promise<void> | void,
): void {
  if (outcome !== "success") return;
  void reloadSnapshot();
}
