import type { StatisticsFlowApiItem } from "@/api/types";
import type { TrafficScope } from "@/utils/traffic-scope";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

import { getFlowStatistics } from "@/api";
import { HourlyFlowChart } from "@/components/hourly-flow-chart";
import { Button } from "@/shadcn-bridge/heroui/button";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { useI18n } from "@/i18n";
import {
  REAL_TRAFFIC_NOTE,
  formatTrafficFlow,
  trafficScopeNote,
  trafficScopeRequest,
  summarizeTrafficSeries,
} from "@/utils/traffic-scope";

/** Real upload/download readout used by lists, details and cards. */
export function TrafficAmounts({
  inFlow = 0,
  outFlow = 0,
  className = "",
}: {
  inFlow?: number;
  outFlow?: number;
  className?: string;
}) {
  const { t } = useI18n();

  return (
    <span
      className={`whitespace-nowrap tabular-nums ${className}`}
      title={t(REAL_TRAFFIC_NOTE)}
    >
      {formatTrafficFlow(inFlow, outFlow)}
    </span>
  );
}

/**
 * 24-hour real traffic trend with an explicit metering scope. Reloads only
 * when the owning sheet opens or the object changes.
 */
export function TrafficHistoryPanel({
  scope,
  objectId,
  active = true,
}: {
  scope: TrafficScope;
  objectId?: number;
  active?: boolean;
}) {
  const { t } = useI18n();
  const [flows, setFlows] = useState<StatisticsFlowApiItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!active) return;
    if (scope !== "global" && (!objectId || objectId <= 0)) return;
    setLoading(true);
    setFailed(false);
    try {
      const request =
        scope === "global" ? {} : trafficScopeRequest(scope, objectId);
      const res = await getFlowStatistics(request);

      if (res.code === 0) {
        setFlows(Array.isArray(res.data) ? res.data : []);
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [active, objectId, scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = summarizeTrafficSeries(flows);
  const note = trafficScopeNote(scope);

  return (
    <section
      className="mt-3 space-y-1.5 border-t border-divider pt-3"
      data-testid="traffic-history-scope"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-data">
        <span>{t("历史趋势")}</span>
        <span className="tabular-nums text-foreground">
          {formatTrafficFlow(totals.inFlow, totals.outFlow)}
        </span>
      </div>
      <p className="text-[0.7rem] leading-4 text-muted-data">
        <span data-testid="traffic-scope-note">{t(note)}</span>
        {" · "}
        {t(REAL_TRAFFIC_NOTE)}
      </p>
      {failed ? (
        <p className="py-2 text-xs text-muted-data">
          {t("暂时无法读取历史趋势")}
        </p>
      ) : loading && flows.length === 0 ? (
        <p className="py-2 text-xs text-muted-data">
          {t("正在读取历史趋势...")}
        </p>
      ) : (
        <HourlyFlowChart flows={flows} height={92} scopeNote={t(note)} />
      )}
      <p className="text-[0.7rem] text-muted-data">
        {t(
          "重置只清零当前对象的累计显示，从重置点重新累计；历史趋势保留，不影响其他对象和规则启停。",
        )}
      </p>
    </section>
  );
}

/** Confirm reset of one object's cumulative real traffic counters. */
export function ResetTrafficModal({
  isOpen,
  title,
  name,
  loading,
  onClose,
  onConfirm,
}: {
  isOpen: boolean;
  title: string;
  name: string;
  loading: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();

  return (
    <Modal
      classNames={{
        base: "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden",
      }}
      isOpen={isOpen}
      placement="center"
      scrollBehavior="inside"
      size="lg"
      onOpenChange={(open) => !open && onClose()}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-1">
              <h2 className="text-lg font-bold text-secondary">
                {t("确认重置流量")}
              </h2>
            </ModalHeader>
            <ModalBody>
              <p className="text-default-600">
                {t("确定要重置{title}", { title })}{" "}
                <span className="font-semibold text-foreground">
                  &quot;{name}&quot;
                </span>{" "}
                {t("的累计真实上传和下载流量吗？")}
              </p>
              <p className="mt-2 text-small text-default-500">
                {t(
                  "只从重置点重新累计该对象，历史趋势保留，不改变规则启停，也不影响其他服务器、隧道或规则。",
                )}
              </p>
            </ModalBody>
            <ModalFooter>
              <Button isDisabled={loading} variant="light" onPress={close}>
                {t("取消")}
              </Button>
              <Button color="secondary" isLoading={loading} onPress={onConfirm}>
                {t("重置")}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

/** Toast helper shared by manual reset handlers. */
export function resetTrafficFeedback(
  resultCode: number,
  message: string | undefined,
  successText: string,
  toastError: (msg: string) => void,
) {
  if (resultCode !== 0) {
    toastError(message || "流量重置失败");

    return false;
  }
  toast.success(successText);

  return true;
}
