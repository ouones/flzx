import type { StatisticsFlowApiItem } from "@/api/types";

import { formatTraffic } from "./traffic.ts";

export type TrafficScope = "global" | "node" | "tunnel" | "forward";

/** Upload is bytes entering the entry port toward the target; download is the target's return bytes. */
export const REAL_TRAFFIC_NOTE =
  "↑ 上传：进入入口端口并发往目标；↓ 下载：目标返回。按节点采集的原始字节统计，不乘计费倍率，也不依赖用户结算。";

const SCOPE_NOTES: Record<TrafficScope, string> = {
  global: "全局范围：全部节点入口收发的真实上传与下载，不受地图筛选影响",
  node: "服务器范围：仅统计该服务器入口端口经节点采集的真实字节",
  tunnel: "隧道范围：该隧道下所有转发规则入口端口的真实字节合计",
  forward:
    "规则范围：该规则所有入口端口的真实字节合计，多入口按节点分别采集后相加",
};

export function trafficScopeNote(scope: TrafficScope): string {
  return SCOPE_NOTES[scope];
}

export function trafficScopeRequest(
  scope: TrafficScope,
  id?: number,
): { scope?: "node" | "tunnel" | "forward"; id?: number } {
  if (scope === "global") return {};
  if (!id || id <= 0 || !Number.isFinite(id)) {
    throw new Error("缺少统计对象编号");
  }

  return { scope, id };
}

export function summarizeTrafficSeries(points: StatisticsFlowApiItem[]): {
  inFlow: number;
  outFlow: number;
  flow: number;
} {
  let inFlow = 0;
  let outFlow = 0;
  let flow = 0;

  for (const point of points) {
    const inValue = Math.max(0, Number(point.inFlow) || 0);
    const outValue = Math.max(0, Number(point.outFlow) || 0);

    inFlow += inValue;
    outFlow += outValue;
    flow += inValue + outValue;
  }

  return { inFlow, outFlow, flow };
}

export function formatTrafficFlow(inFlow = 0, outFlow = 0): string {
  return `↑ ${formatTraffic(inFlow)} ↓ ${formatTraffic(outFlow)}`;
}
