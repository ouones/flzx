import type {
  NetworkPortLinkCandidateApiItem,
  NetworkPortLinkTargetApiItem,
} from "@/api/types";
import type { Forward } from "@/pages/forward/types";
import type { PortLinkMarkerInfo } from "@/pages/forward/port-link";

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";

import { createPortLink, getPortLinkCandidates } from "@/api";
import { Input } from "@/components/ui/input";
import { formatHostPort } from "@/pages/forward/path-view";
import { Button } from "@/shadcn-bridge/heroui/button";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

const modalBase = "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden";

function targetLabel(target: NetworkPortLinkTargetApiItem): string {
  return target.raw || formatHostPort(target.host, target.port);
}

function candidateAddress(candidate: NetworkPortLinkCandidateApiItem): string {
  const host = candidate.ip || candidate.addresses?.[0] || "";

  return formatHostPort(host, candidate.port) || `:${candidate.port}`;
}

export interface PortLinkModalProps {
  forward: Forward | null;
  onClose: () => void;
  onMarked: () => Promise<void> | void;
}

/** Mark a specific upstream target port as connected to a downstream entry. */
export function PortLinkModal({
  forward,
  onClose,
  onMarked,
}: PortLinkModalProps) {
  const [targets, setTargets] = useState<NetworkPortLinkTargetApiItem[]>([]);
  const [selectedTargetIndex, setSelectedTargetIndex] = useState<number | null>(
    null,
  );
  const [candidates, setCandidates] = useState<
    NetworkPortLinkCandidateApiItem[]
  >([]);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const requestSeq = useRef(0);
  const targetSeq = useRef(0);
  const open = Boolean(forward);

  const loadCandidates = useCallback(
    async (forwardId: number, targetIndex: number, keepError?: string) => {
      const seq = ++requestSeq.current;

      setLoading(true);
      setError(keepError ?? null);
      setCandidates([]);
      setSelectedEntryId(null);
      try {
        const res = await getPortLinkCandidates({
          upstreamForwardId: forwardId,
          upstreamTargetIndex: targetIndex,
        });

        if (seq !== requestSeq.current) return;
        if (res.code !== 0) {
          setError(res.msg || "获取入口端口失败");

          return;
        }
        setCandidates(res.data?.candidates ?? []);
      } catch {
        if (seq === requestSeq.current) setError("获取入口端口失败");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [],
  );

  const loadTargets = useCallback(
    async (forwardId: number, keepError?: string) => {
      const seq = ++targetSeq.current;

      requestSeq.current += 1;

      setLoading(true);
      setError(keepError ?? null);
      setSelectedTargetIndex(null);
      setCandidates([]);
      setSelectedEntryId(null);
      try {
        const res = await getPortLinkCandidates({
          upstreamForwardId: forwardId,
        });

        if (seq !== targetSeq.current) return;
        if (res.code !== 0) {
          setError(res.msg || "获取目标端口失败");
          setLoading(false);

          return;
        }
        const nextTargets = res.data?.targets ?? [];

        setTargets(nextTargets);
        if (nextTargets.length === 1) {
          setSelectedTargetIndex(nextTargets[0].index);
          await loadCandidates(forwardId, nextTargets[0].index, keepError);
        } else {
          setLoading(false);
        }
      } catch {
        if (seq === targetSeq.current) {
          setError("获取目标端口失败");
          setLoading(false);
        }
      }
    },
    [loadCandidates],
  );

  useEffect(() => {
    targetSeq.current += 1;
    requestSeq.current += 1;
    setTargets([]);
    setSelectedTargetIndex(null);
    setCandidates([]);
    setSelectedEntryId(null);
    setSearch("");
    setError(null);
    setSubmitting(false);
    setLoading(false);
    if (!forward) return;
    void loadTargets(forward.id);

    return () => {
      targetSeq.current += 1;
      requestSeq.current += 1;
    };
  }, [forward, loadTargets]);

  const chooseTarget = (index: number) => {
    if (!forward) return;
    setSelectedTargetIndex(index);
    void loadCandidates(forward.id, index);
  };

  const query = search.trim().toLowerCase();
  const visibleCandidates = candidates.filter((candidate) => {
    if (!query) return true;
    const haystack = [
      candidate.forwardName,
      candidate.nodeName,
      candidate.ip,
      ...(candidate.addresses ?? []),
      String(candidate.port),
      candidate.remoteAddr ?? "",
    ]
      .join(" ")
      .toLowerCase();

    return haystack.includes(query);
  });

  const submit = async () => {
    if (
      !forward ||
      selectedTargetIndex === null ||
      !selectedEntryId ||
      submitting
    ) {
      return;
    }
    const selectedTarget = targets.find(
      (target) => target.index === selectedTargetIndex,
    );
    const selectedCandidate = candidates.find(
      (candidate) => candidate.entryId === selectedEntryId,
    );

    if (!selectedTarget || !selectedCandidate) {
      setError("端口互联信息已变化，请重新选择");
      if (forward)
        void loadTargets(forward.id, "端口互联信息已变化，请重新选择");

      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await createPortLink({
        upstreamForwardId: forward.id,
        upstreamTargetIndex: selectedTarget.index,
        downstreamEntryId: selectedCandidate.entryId,
        upstreamTarget:
          formatHostPort(selectedTarget.host, selectedTarget.port) ||
          selectedTarget.raw,
        downstreamEntryAddress: candidateAddress(selectedCandidate),
      });

      if (res.code !== 0) {
        const message = res.msg || "标记失败";

        setError(message);
        setSubmitting(false);
        if (message.includes("重新选择")) {
          void loadTargets(forward.id, message);
        }

        return;
      }
      toast.success("已标记端口互联");
      await onMarked();
      onClose();
    } catch {
      setError("标记失败");
      setSubmitting(false);
    }
  };

  const selectedTarget =
    selectedTargetIndex !== null
      ? targets.find((target) => target.index === selectedTargetIndex)
      : undefined;

  return (
    <Modal
      classNames={{ base: modalBase }}
      isOpen={open}
      placement="center"
      scrollBehavior="inside"
      size="lg"
      onOpenChange={(next) => !next && onClose()}
    >
      <ModalContent data-testid="port-link-modal">
        {(close) => (
          <>
            <ModalHeader closable className="flex flex-col gap-0.5">
              <h2 className="text-base font-semibold">标记端口已互联</h2>
            </ModalHeader>
            <ModalBody>
              <div className="space-y-4 text-sm">
                <div className="space-y-2 text-default-600">
                  <p>
                    如果你已在 IX
                    或第三方转发服务商后台把当前目标端口转发到下一条规则的入口端口，可以在这里标记这两个端口，补全转发链路。
                  </p>
                  <p className="text-xs text-muted-data">
                    仅用于补全链路展示，不会修改实际转发配置。
                  </p>
                </div>

                <section className="space-y-2">
                  <h3 className="text-sm font-medium">当前目标端口</h3>
                  {targets.length > 1 && (
                    <p className="text-xs text-muted-data">
                      多目标规则请先选择要标记的目标分支，其他分支保持不变。
                    </p>
                  )}
                  {targets.length === 0 && !loading && (
                    <p className="text-xs text-muted-data">
                      没有可标记的目标端口
                    </p>
                  )}
                  {targets.length > 1 ? (
                    <div className="flex flex-wrap gap-2">
                      {targets.map((target) => {
                        const active = selectedTargetIndex === target.index;

                        return (
                          <button
                            key={target.index}
                            aria-pressed={active}
                            className={`rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors ${
                              active
                                ? "border-primary bg-primary/10 text-foreground"
                                : "border-divider text-default-700 hover:bg-default-100"
                            }`}
                            data-testid="port-link-target"
                            type="button"
                            onClick={() => chooseTarget(target.index)}
                          >
                            {targetLabel(target)}
                          </button>
                        );
                      })}
                    </div>
                  ) : selectedTarget ? (
                    <div
                      className="rounded-lg border border-divider bg-default-50 px-3 py-2 font-mono text-xs"
                      data-testid="port-link-current-target"
                    >
                      {targetLabel(selectedTarget)}
                    </div>
                  ) : null}
                </section>

                <section className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="port-link-search"
                  >
                    选择已互联的入口端口
                  </label>
                  <Input
                    aria-label="搜索入口端口"
                    disabled={selectedTargetIndex === null}
                    id="port-link-search"
                    placeholder="搜索规则名称、IP、域名或端口"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  {selectedTargetIndex === null ? (
                    <p className="text-xs text-muted-data">
                      请先选择目标分支后查看可选入口。
                    </p>
                  ) : loading ? (
                    <p className="text-xs text-muted-data">
                      正在加载入口端口...
                    </p>
                  ) : visibleCandidates.length === 0 ? (
                    <p className="text-xs text-muted-data">
                      没有匹配的入口端口
                    </p>
                  ) : (
                    <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                      {visibleCandidates.map((candidate) => {
                        const active = selectedEntryId === candidate.entryId;

                        return (
                          <button
                            key={candidate.entryId}
                            aria-pressed={active}
                            className={`block w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                              active
                                ? "border-primary bg-primary/5"
                                : "border-divider hover:bg-default-50"
                            }`}
                            data-testid="port-link-candidate"
                            type="button"
                            onClick={() => {
                              setSelectedEntryId(candidate.entryId);
                              setError(null);
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="min-w-0 truncate text-[0.8125rem] font-medium">
                                {candidate.forwardName}
                              </span>
                              <span className="shrink-0 text-xs text-muted-data">
                                {candidate.nodeName}
                              </span>
                            </div>
                            <div className="mt-0.5 break-all font-mono text-xs tabular-nums text-muted-data">
                              {candidateAddress(candidate)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>

                {error && (
                  <p className="text-xs text-danger" role="alert">
                    {error}
                  </p>
                )}
              </div>
            </ModalBody>
            <ModalFooter>
              <Button isDisabled={submitting} variant="light" onPress={close}>
                取消
              </Button>
              <Button
                color="primary"
                isDisabled={
                  selectedTargetIndex === null || !selectedEntryId || loading
                }
                isLoading={submitting}
                onPress={() => void submit()}
              >
                确认标记
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

export interface UnmarkPortLinkModalProps {
  marker: PortLinkMarkerInfo | null;
  onClose: () => void;
  onConfirm: (marker: PortLinkMarkerInfo) => Promise<void> | void;
}

/** Confirm removing one manual port-link marker. */
export function UnmarkPortLinkModal({
  marker,
  onClose,
  onConfirm,
}: UnmarkPortLinkModalProps) {
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(false);
  }, [marker]);

  return (
    <Modal
      classNames={{ base: modalBase }}
      isOpen={Boolean(marker)}
      placement="center"
      scrollBehavior="inside"
      size="md"
      onOpenChange={(next) => !next && onClose()}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader closable className="flex flex-col gap-0.5">
              <h2 className="text-base font-semibold">解除端口互联标记</h2>
            </ModalHeader>
            <ModalBody>
              <div className="space-y-2 text-sm text-default-600">
                <p>
                  解除端口互联标记？解除后，完整路径将分开展示，不会影响实际转发。
                </p>
                {marker && (
                  <p className="break-all font-mono text-xs text-muted-data">
                    {marker.upstreamTarget} → {marker.downstreamAddress}
                  </p>
                )}
              </div>
            </ModalBody>
            <ModalFooter>
              <Button isDisabled={loading} variant="light" onPress={close}>
                取消
              </Button>
              <Button
                color="danger"
                isLoading={loading}
                onPress={async () => {
                  if (!marker) return;
                  setLoading(true);
                  try {
                    await onConfirm(marker);
                  } finally {
                    setLoading(false);
                  }
                }}
              >
                解除标记
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
