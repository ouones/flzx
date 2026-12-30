import type {
  AxiosAdapter,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios";

import axios from "axios";
import toast from "react-hot-toast";

import { demoAgent, demoAgentRequest } from "./agent-updates";

import { t } from "@/i18n";
import { writeLoginSession } from "@/utils/session";

/**
 * The online demo (VITE_DEMO=true builds, published with the docs): the
 * panel runs without a backend. Every API call is answered in the browser
 * from responses recorded on a panel seeded with sample data
 * (fixtures.json); changes report success but are not kept.
 */
export const IS_DEMO = import.meta.env.VITE_DEMO === "true";

type Entry = {
  key: string;
  res: { code: number; msg: string; data?: unknown };
};
type Fixtures = {
  recordedAt: number;
  admin: Record<string, Entry[]>;
};

function buildDemoStatisticsFlows(totals?: {
  inFlow: number;
  outFlow: number;
}) {
  const now = new Date();
  const currentHour = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    0,
    0,
    0,
  );
  const baseIn = 60 * 1024 ** 3;
  const baseOut = 110 * 1024 ** 3;
  const targetIn = totals?.inFlow ?? baseIn;
  const targetOut = totals?.outFlow ?? baseOut;
  const waves = Array.from({ length: 24 }, (_, idx) => {
    const wave = 0.35 + 0.65 * Math.sin(((idx + 4) / 24) * Math.PI * 2) ** 2;

    return 280 + 960 * wave + ((idx * 137) % 190);
  });
  const weightSum = waves.reduce((sum, weight) => sum + weight, 0);

  return waves.map((weight, idx) => {
    const slot = new Date(currentHour.getTime() - (23 - idx) * 3600_000);
    const inFlow = Math.round((targetIn * weight) / weightSum);
    const outFlow = Math.round((targetOut * weight) / weightSum);

    return {
      id: idx + 1,
      flow: inFlow + outFlow,
      inFlow,
      outFlow,
      time: `${String(slot.getHours()).padStart(2, "0")}:00`,
      timestamp: slot.getTime(),
    };
  });
}

function demoTrafficTotals(
  book: Record<string, Entry[]>,
  scope?: string,
  id?: number,
): { inFlow: number; outFlow: number } {
  const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
    id: number;
    tunnelId?: number;
    inFlow?: number;
    outFlow?: number;
  }>;
  const tunnels = (book["tunnel/list"]?.[0]?.res.data ?? []) as Array<{
    id: number;
    inNodeId?: Array<{ nodeId: number }>;
  }>;
  const visible = forwards;

  if (scope === "forward") {
    const row = visible.find((f) => f.id === id);

    return { inFlow: row?.inFlow ?? 0, outFlow: row?.outFlow ?? 0 };
  }
  if (scope === "tunnel") {
    return visible
      .filter((f) => f.tunnelId === id)
      .reduce(
        (acc, f) => ({
          inFlow: acc.inFlow + (f.inFlow ?? 0),
          outFlow: acc.outFlow + (f.outFlow ?? 0),
        }),
        { inFlow: 0, outFlow: 0 },
      );
  }
  if (scope === "node") {
    const tunnelIds = new Set(
      tunnels
        .filter((t) => (t.inNodeId ?? []).some((n) => n.nodeId === id))
        .map((t) => t.id),
    );

    return visible
      .filter((f) => tunnelIds.has(f.tunnelId ?? 0))
      .reduce(
        (acc, f) => ({
          inFlow: acc.inFlow + (f.inFlow ?? 0),
          outFlow: acc.outFlow + (f.outFlow ?? 0),
        }),
        { inFlow: 0, outFlow: 0 },
      );
  }

  return visible.reduce(
    (acc, f) => ({
      inFlow: acc.inFlow + (f.inFlow ?? 0),
      outFlow: acc.outFlow + (f.outFlow ?? 0),
    }),
    { inFlow: 0, outFlow: 0 },
  );
}

const WRITE_WORDS = new Set(
  "create save update delete remove assign reset toggle import install control regenerate pause resume redeploy batch force run refresh split rollback test dismiss restore export reconcile clear login register finish begin verify".split(
    " ",
  ),
);
const isWrite = (segment: string) => WRITE_WORDS.has(segment.split("-")[0]);

const canon = (body: unknown) => {
  if (body === undefined || body === null || body === "") return "";
  try {
    const value = typeof body === "string" ? JSON.parse(body) : body;

    return JSON.stringify(sortKeys(value));
  } catch {
    return String(body);
  }
};

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }

  return v;
}

/**
 * Moves recorded times (last seen, expiry, chart windows) forward by the
 * time since the recording, so the demo always looks current.
 */
function shiftTimes(v: unknown, recordedAt: number, delta: number): unknown {
  if (typeof v === "number") {
    return v > 1.6e12 && Math.abs(v - recordedAt) < 400 * 86400000
      ? v + delta
      : v;
  }
  if (Array.isArray(v)) return v.map((x) => shiftTimes(x, recordedAt, delta));
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as object).map(([k, x]) => [
        k,
        shiftTimes(x, recordedAt, delta),
      ]),
    );
  }

  return v;
}

interface DemoPortLink {
  id: number;
  upstreamForwardId: number;
  upstreamTargetIndex: number;
  downstreamEntryId: string;
  downstreamForwardId: number;
  upstreamTarget: string;
}

const demoExampleLatencyByForwardId: Record<number, number> = {
  7: 35,
  8: 48,
  9: 83,
  10: 42,
  11: 57,
  12: 76,
};
// Preview-only paths have synthetic entries, so they should not add mapped servers.
const demoExampleForwardIds = new Set([7, 8, 9, 10, 11, 12]);
const demoExampleEntryNames: Record<number, string> = {
  7: "杭州入口",
  8: "香港下游入口",
  9: "日本入口",
  10: "共享下游入口 A",
  11: "共享下游入口 B",
  12: "东京共享下游入口",
};

let demoPortLinks: DemoPortLink[] = [
  {
    id: 9001,
    upstreamForwardId: 7,
    upstreamTargetIndex: 0,
    downstreamEntryId: "f8-n0-p32443",
    downstreamForwardId: 8,
    upstreamTarget: "198.51.100.20:10450",
  },
  {
    id: 9002,
    upstreamForwardId: 10,
    upstreamTargetIndex: 0,
    downstreamEntryId: "f12-n0-p36443",
    downstreamForwardId: 12,
    upstreamTarget: "203.0.113.11:36000",
  },
  {
    id: 9003,
    upstreamForwardId: 11,
    upstreamTargetIndex: 0,
    downstreamEntryId: "f12-n0-p36443",
    downstreamForwardId: 12,
    upstreamTarget: "203.0.113.12:36000",
  },
];
let demoNextPortLinkId = 9004;

interface DemoForwardTargetLabel {
  forwardId: number;
  host: string;
  port: number;
}

let demoForwardTargetLabels: DemoForwardTargetLabel[] = [
  { forwardId: 7, host: "198.51.100.20", port: 10450 },
];

function normalizeDemoTarget(
  raw: string,
): { host: string; port: number } | null {
  const trimmed = raw.trim();
  const bracketed = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed);
  const plain = /^([^:]+):(\d+)$/.exec(trimmed);

  if (!bracketed && !plain) return null;
  const rawHost = (bracketed ?? plain)![1];
  const port = Number((bracketed ?? plain)![2]);

  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (bracketed) {
    try {
      const canonical = new URL(`http://[${rawHost}]`).hostname;

      if (!canonical.startsWith("[")) return null;
      const host = canonical.slice(1, -1).toLowerCase();

      return host.includes(":") ? { host, port } : null;
    } catch {
      return null;
    }
  }
  const octets = rawHost.split(".");

  if (
    octets.length !== 4 ||
    !octets.every(
      (part) =>
        /^\d{1,3}$/.test(part) &&
        (part.length === 1 || !part.startsWith("0")) &&
        Number(part) <= 255,
    )
  ) {
    return null;
  }

  return { host: rawHost, port };
}

function formatDemoTargetHostPort(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

function demoLatencyMs(segmentId: string, forwardId: number): number {
  const exampleLatency = demoExampleLatencyByForwardId[forwardId];

  if (exampleLatency !== undefined) return exampleLatency;

  let hash = 0;

  for (const ch of segmentId) hash = (hash * 31 + ch.charCodeAt(0)) % 10000;

  return 18 + (hash % 65);
}

function buildDemoNetworkSnapshot(book: Record<string, Entry[]>) {
  const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
    id: number;
    name: string;
    tunnelId: number;
    tunnelName?: string;
    inIp?: string;
    inPort?: number;
    listenIp?: string;
    remoteAddr?: string;
    strategy?: string;
    status?: number;
    addressGeo?: Record<
      string,
      { countryCode?: string; countrySource?: string }
    >;
  }>;
  const tunnels = (book["tunnel/list"]?.[0]?.res.data ?? []) as Array<{
    id: number;
    name?: string;
    status?: number;
    inNodeId?: Array<{ nodeId: number }>;
  }>;
  const nodes = (book["node/list"]?.[0]?.res.data ?? []) as Array<{
    id: number;
    name: string;
    status: number;
    serverIp?: string;
    countryCode?: string;
    countrySource?: string;
  }>;
  const visibleForwards = forwards;
  const entryNodesByTunnel = new Map<number, number[]>();

  for (const tunnel of tunnels) {
    const ids = (tunnel.inNodeId || [])
      .map((entry) => entry.nodeId)
      .filter((id) => Number.isFinite(id));

    entryNodesByTunnel.set(tunnel.id, ids);
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const tunnelById = new Map(tunnels.map((tunnel) => [tunnel.id, tunnel]));
  const entryNodeIds = new Set<number>();

  for (const forward of visibleForwards) {
    for (const nodeId of entryNodesByTunnel.get(forward.tunnelId) || []) {
      entryNodeIds.add(nodeId);
    }
  }
  // The administrator sees every managed server as a real target, including
  // nodes that are not an entry of any visible rule.
  const visibleNodeIds = new Set(nodes.map((node) => node.id));
  const segments = visibleForwards.map((forward) => {
    const tunnel = tunnelById.get(forward.tunnelId);
    const entryNodeIDs = demoExampleForwardIds.has(forward.id)
      ? [0]
      : entryNodesByTunnel.get(forward.tunnelId) || [];
    const nodeId = entryNodeIDs[0] ?? 0;
    const node = nodeById.get(nodeId);
    const port = forward.inPort ?? 0;
    const firstEntry = (forward.inIp || "").split(",")[0]?.trim() || "";
    const bracketed = /^\[([^\]]+)\]:(\d+)$/.exec(firstEntry);
    const plain = /^([^:]+):(\d+)$/.exec(firstEntry);
    const entryIp = bracketed?.[1] || plain?.[1] || node?.serverIp || "";
    const entryId = `f${forward.id}-n${nodeId}-p${port}`;
    const rawTarget = (forward.remoteAddr || "").split(",")[0]?.trim() || "";
    const match = /^\[?([^\]]+)\]?:(\d+)$/.exec(rawTarget);
    const host = match?.[1] ?? rawTarget;
    const targetPort = match ? Number(match[2]) : 0;
    const segmentId = `${entryId}-t0-ip:${host}:${targetPort}`;
    const targetNodeId = nodes.find((item) => item.serverIp === host)?.id;
    const entryNode = node;
    const targetHost = host
      .trim()
      .replace(/^\[|\]$/g, "")
      .toLowerCase();
    const targetIxEntry = demoForwardTargetLabels.some(
      (label) =>
        label.forwardId === forward.id &&
        label.host === targetHost &&
        label.port === targetPort,
    );
    const entryGeo = forward.addressGeo?.[entryIp];
    const targetGeo = forward.addressGeo?.[host];

    const entries = (entryNodeIDs.length > 0 ? entryNodeIDs : [0]).map(
      (entryNodeId, index) => {
        const entryNode = nodeById.get(entryNodeId);
        const entryAddress =
          (forward.inIp || "").split(",")[index]?.trim() || "";
        const b = /^\[([^\]]+)\]:(\d+)$/.exec(entryAddress);
        const p = /^([^:]+):(\d+)$/.exec(entryAddress);
        const ip = b?.[1] || p?.[1] || entryNode?.serverIp || "";
        const entryPort = b?.[2] ? Number(b[2]) : p?.[2] ? Number(p[2]) : port;

        return {
          id: `f${forward.id}-n${entryNodeId}-p${entryPort}`,
          forwardId: forward.id,
          nodeId: entryNodeId,
          nodeName:
            demoExampleEntryNames[forward.id] ||
            entryNode?.name ||
            `node_${entryNodeId}`,
          ip,
          addresses: ip ? [ip] : [],
          port: entryPort,
          bindIp: forward.listenIp || "",
          wildcard: !forward.listenIp,
          protocols: ["tcp", "udp"],
          tcpSupported: true,
          countryCode: (forward.addressGeo?.[ip]?.countryCode ||
            entryNode?.countryCode) as string | undefined,
          countrySource: (forward.addressGeo?.[ip]?.countrySource ||
            entryNode?.countrySource) as string | undefined,
        };
      },
    );

    return {
      id: segmentId,
      forwardId: forward.id,
      forwardName: forward.name,
      tunnelId: forward.tunnelId,
      tunnelName: forward.tunnelName || "",
      strategy: forward.strategy || "round",
      status: forward.status ?? 1,
      paused:
        (forward.status ?? 1) !== 1 || Boolean(tunnel && tunnel.status !== 1),
      entry: {
        id: entryId,
        forwardId: forward.id,
        nodeId,
        nodeName:
          demoExampleEntryNames[forward.id] ||
          entryNode?.name ||
          `node_${nodeId}`,
        ip: entryIp,
        addresses: entryIp ? [entryIp] : [],
        port,
        bindIp: forward.listenIp || "",
        wildcard: !forward.listenIp,
        protocols: ["tcp", "udp"],
        tcpSupported: true,
        countryCode: entryGeo?.countryCode || entryNode?.countryCode,
        countrySource: entryGeo?.countrySource || entryNode?.countrySource,
      },
      entries,
      target: {
        index: 0,
        count: 1,
        host: demoExampleForwardIds.has(forward.id) ? "" : host,
        raw: rawTarget,
        ip: demoExampleForwardIds.has(forward.id) ? "" : host,
        port: targetPort,
        kind: "ip",
        nodeId:
          targetNodeId && visibleNodeIds.has(targetNodeId)
            ? targetNodeId
            : null,
        ...(targetIxEntry ? { ixEntry: true } : {}),
        countryCode: targetGeo?.countryCode,
        countrySource: targetGeo?.countrySource,
      },
      linkState: "terminal",
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    };
  });
  const links: Array<Record<string, unknown>> = [];
  const entryByAddress = new Map<string, string>();

  for (const segment of segments) {
    const entry = segment.entry as {
      id: string;
      ip: string;
      port: number;
    };

    if (entry.ip && entry.port) {
      entryByAddress.set(`${entry.ip}:${entry.port}`, entry.id);
    }
  }
  const linkedSegments = segments.map((segment) => {
    const target = segment.target as {
      ip: string;
      port: number;
      kind: string;
    };

    if (!target.ip) return segment;
    const downstream = entryByAddress.get(`${target.ip}:${target.port}`);

    if (!downstream || downstream === segment.entry.id) return segment;
    const downstreamForward = segments.find(
      (item) => item.entry.id === downstream,
    );

    links.push({
      upstreamSegmentId: segment.id,
      entryId: downstream,
      forwardId: downstreamForward?.forwardId ?? 0,
      source: "auto",
    });

    return { ...segment, linkState: "linked" };
  });
  const segmentByEntry = new Map(
    linkedSegments.map((segment) => [segment.entry.id, segment]),
  );
  const autoLinkedSegmentIds = new Set(
    links.map((link) => link.upstreamSegmentId),
  );

  for (const marker of demoPortLinks) {
    if (!segmentByEntry.has(marker.downstreamEntryId)) continue;
    for (const segment of linkedSegments) {
      if (
        segment.forwardId !== marker.upstreamForwardId ||
        segment.target.index !== marker.upstreamTargetIndex ||
        autoLinkedSegmentIds.has(segment.id)
      ) {
        continue;
      }
      links.push({
        upstreamSegmentId: segment.id,
        entryId: marker.downstreamEntryId,
        forwardId: marker.downstreamForwardId,
        source: "manual",
        markerId: marker.id,
        upstreamForwardId: marker.upstreamForwardId,
        upstreamTargetIndex: marker.upstreamTargetIndex,
        upstreamTarget: marker.upstreamTarget,
      });
    }
  }
  const visibleNodes = nodes
    .filter((node) => visibleNodeIds.has(node.id))
    .map((node) => ({
      id: node.id,
      name: node.name,
      status: node.status,
      countryCode: node.countryCode,
      countrySource: node.countrySource,
    }));
  const results: Record<string, { status: string; latencyMs: number | null }> =
    {};

  for (const segment of linkedSegments) {
    const entryNode = nodeById.get(segment.entry.nodeId);
    const targetNode =
      segment.target.nodeId == null
        ? undefined
        : nodeById.get(segment.target.nodeId);
    const offline =
      (segment.entry.nodeId !== 0 && entryNode?.status !== 1) ||
      (segment.target.nodeId != null && targetNode?.status !== 1);
    const hasProbeTarget =
      segment.target.port > 0 &&
      (Boolean(segment.target.ip) ||
        demoExampleForwardIds.has(segment.forwardId));

    results[segment.id] = segment.paused
      ? { status: "paused", latencyMs: null }
      : offline
        ? { status: "offline", latencyMs: null }
        : !segment.tcpSupported
          ? { status: "unsupported", latencyMs: null }
          : !hasProbeTarget
            ? { status: "untested", latencyMs: null }
            : {
                status: "ok",
                latencyMs: demoLatencyMs(segment.id, segment.forwardId),
              };
  }
  const externalByKey = new Map<
    string,
    {
      id: string;
      host: string;
      ip: string;
      ports: number[];
      countryCode?: string;
      countrySource?: string;
    }
  >();

  for (const segment of linkedSegments) {
    if (demoExampleForwardIds.has(segment.forwardId)) continue;

    const target = segment.target as {
      nodeId?: number | null;
      host?: string;
      ip?: string;
      port?: number;
      countryCode?: string;
      countrySource?: string;
    };

    if (target.nodeId != null) continue;
    const ip = (target.ip ?? "").trim();
    const host = (target.host ?? ip).trim();

    if (!ip && !host) continue;
    const id = ip && host === ip ? `ext:${ip}` : `ext:${host}@${ip}`;
    const key = `address:${ip || host}`;
    let external = externalByKey.get(key);

    if (!external) {
      external = {
        id,
        host: host || ip,
        ip,
        ports: [],
        countryCode: target.countryCode,
        countrySource: target.countrySource,
      };
      externalByKey.set(key, external);
    }
    if (
      target.port &&
      target.port > 0 &&
      !external.ports.includes(target.port)
    ) {
      external.ports.push(target.port);
    }
  }
  const externalNodes = Array.from(externalByKey.values()).map((node) => ({
    ...node,
    ports: [...node.ports].sort((a, b) => a - b),
  }));

  return {
    revision: `demo-${fixtures?.recordedAt ?? 0}-${demoPortLinks.map((item) => item.id).join(".")}`,
    scope: "full",
    generatedAt: Date.now(),
    nodes: visibleNodes,
    externalNodes,
    segments: linkedSegments,
    links,
    results,
  };
}

let fixtures: Fixtures | null = null;

// The check is inline so other builds drop the recording entirely.
const loadFixtures = async (): Promise<Fixtures> =>
  import.meta.env.VITE_DEMO === "true"
    ? ((await import("./fixtures.json")).default as Fixtures)
    : { recordedAt: 0, admin: {} };

let lastNotice = 0;

async function answer(config: InternalAxiosRequestConfig) {
  fixtures ??= await loadFixtures();
  const raw = (config.url ?? "").replace(/^https?:\/\/[^/]+/, "");
  const path = raw.replace(/^\/?(api\/v1\/)?/, "");
  const bare = path.split("?")[0];
  const key = canon(config.data);
  const book = fixtures.admin;
  const entries =
    book[path] ??
    book[bare] ??
    Object.entries(book).find(([p]) => p.split("?")[0] === bare)?.[1];
  const last = bare.split("/").pop() ?? "";
  const write = isWrite(last);
  const delta = Math.max(0, Date.now() - fixtures.recordedAt);

  if (bare.startsWith("notification/telegram/")) {
    if (bare !== "notification/telegram/get")
      return { code: -1, msg: "演示环境不保存渠道或发送消息", ts: Date.now() };

    return {
      code: 0,
      msg: "操作成功",
      data: {
        revision: 0,
        enabled: false,
        configured: false,
        chatId: "",
        topicId: 0,
        success: false,
        failure: false,
        threshold: 5,
        windowMinutes: 5,
        cooldownMinutes: 15,
        alerts: {
          nodeOffline: false,
          nodeRecovery: false,
          trafficAbnormal: false,
          realmFailure: false,
        },
        dailyReport: {
          enabled: false,
          time: "08:00",
          timeZone: "",
          tunnels: true,
          forwards: true,
          limit: 5,
        },
        lastTestAt: 0,
        lastTestResult: "",
      },
      ts: Date.now(),
    };
  }
  if (bare === "login/stats") {
    const q = JSON.parse(key || "{}");
    const now = Date.now();
    const sample = {
      ip: "192.0.2.8",
      success: 3,
      failure: 1,
      limited: 0,
      captcha: 0,
      expired: 0,
      system: 0,
      lastAt: now - 120000,
    };
    const rows =
      (!q.ip || q.ip === sample.ip) &&
      (!q.result || ["success", "failure"].includes(q.result)) &&
      (!q.from || q.from <= sample.lastAt) &&
      (!q.to || q.to >= sample.lastAt)
        ? [
            {
              ...sample,
              success: q.result === "failure" ? 0 : 3,
              failure: q.result === "success" ? 0 : 1,
            },
          ]
        : [];

    return {
      code: 0,
      msg: "操作成功",
      data: {
        from: q.from || now - 86400000,
        to: q.to || now,
        hasMore: false,
        rows,
      },
      ts: now,
    };
  }
  if (bare === "totp/status")
    return {
      code: 0,
      msg: "操作成功",
      data: { enabled: false },
      ts: Date.now(),
    };
  if (bare.startsWith("totp/"))
    return { code: -1, msg: "演示环境不绑定验证器", ts: Date.now() };
  if (bare === "session/list")
    return {
      code: 0,
      msg: "操作成功",
      data: [
        {
          deviceId: "demo",
          current: true,
          agent: "Chrome Windows",
          createdAt: Date.now(),
          lastActive: Date.now(),
          expiresAt: Date.now() + 86400000,
        },
      ],
      ts: Date.now(),
    };
  if (bare.startsWith("session/"))
    return { code: -1, msg: "演示环境不修改登录设备", ts: Date.now() };
  if (bare === "network/snapshot") {
    return {
      code: 0,
      msg: "操作成功",
      data: buildDemoNetworkSnapshot(book),
      ts: Date.now(),
    };
  }
  if (bare === "network/refresh") {
    let body: { forwardId?: number; segmentId?: string; revision?: string } =
      {};

    try {
      body = JSON.parse(key || "{}");
    } catch {
      body = {};
    }
    const snapshot = buildDemoNetworkSnapshot(book);

    if (!body.revision || body.revision !== snapshot.revision) {
      return {
        code: 409,
        msg: "快照已过期，请重新加载",
        data: null,
        ts: Date.now(),
      };
    }
    const segment = snapshot.segments.find(
      (item) =>
        item.id === body.segmentId &&
        (body.forwardId === undefined || item.forwardId === body.forwardId),
    ) as
      | {
          id: string;
          forwardId: number;
          paused: boolean;
          tcpSupported: boolean;
          entry: { nodeId: number };
          target: { nodeId?: number | null };
        }
      | undefined;

    if (!segment) {
      return { code: -1, msg: "转发或段不存在", data: null, ts: Date.now() };
    }
    const entryNode = snapshot.nodes.find(
      (node: { id: number }) => node.id === segment.entry.nodeId,
    ) as { status?: number } | undefined;
    const targetNode =
      segment.target.nodeId != null
        ? (snapshot.nodes.find(
            (node: { id: number }) => node.id === segment.target.nodeId,
          ) as { status?: number } | undefined)
        : undefined;
    const offline =
      (segment.entry.nodeId !== 0 && entryNode?.status !== 1) ||
      (segment.target.nodeId != null && targetNode?.status !== 1);
    const result = segment.paused
      ? { status: "paused", latencyMs: null }
      : !segment.tcpSupported
        ? { status: "unsupported", latencyMs: null }
        : offline
          ? { status: "offline", latencyMs: null }
          : {
              status: "ok",
              latencyMs: demoLatencyMs(segment.id, segment.forwardId),
            };

    return {
      code: 0,
      msg: "操作成功",
      data: {
        revision: snapshot.revision,
        segmentId: segment.id,
        result,
      },
      ts: Date.now(),
    };
  }

  if (bare === "flow/statistics") {
    let body: { scope?: string; id?: number } = {};

    try {
      body = JSON.parse(key || "{}");
    } catch {
      body = {};
    }
    const totals = demoTrafficTotals(book, body.scope, body.id);

    return {
      code: 0,
      msg: "操作成功",
      data: buildDemoStatisticsFlows(totals),
      ts: Date.now(),
    };
  }

  if (bare === "node/agent-status" || bare === "node/agent-update") {
    const rows = (book["node/list"]?.[0]?.res.data ?? []) as {
      id: number;
      version: string;
    }[];

    return {
      ...demoAgentRequest(
        rows,
        bare === "node/agent-update" ? JSON.parse(key) : undefined,
      ),
      ts: Date.now(),
    };
  }

  if (bare === "node/install") {
    const addr = "https://panel.demo.flzx.dev";
    const secret = "demo8f2c4a9e1b7d3f6a0c5e2b8d4f1a";
    const makeDocker = (priv: boolean) =>
      `sh -c 'set -eu\nname=flzx-agent\ndata=/etc/flzx-agent\nimage=ghcr.io/shanyang242/flzx-agent:latest\ndocker pull "$image"\ndocker rm -f "$name" 2>/dev/null || true\ndocker run --rm -v "$data:/etc/flzx-agent" --entrypoint /bin/sh "$image" -c "rm -f /etc/flzx-agent/.uninstalled"\ndocker run -d --name "$name" --restart unless-stopped \\\n  --network host --cap-add NET_ADMIN${priv ? " --privileged" : ""} \\\n  -v "$data:/etc/flzx-agent" \\\n  -e FLZX_AGENT_ADDR="${addr}" \\\n  -e FLZX_AGENT_SECRET="${secret}" "$image"'`;
    const makeCompose = (priv: boolean) =>
      `(set -eu\numask 077\nmkdir -p /opt/docker/flzx-agent\ncat <<'EOF' > /opt/docker/flzx-agent/docker-compose.yaml.new\nservices:\n  flzx-agent:\n    image: ghcr.io/shanyang242/flzx-agent:latest\n    container_name: flzx-agent\n    restart: unless-stopped\n    network_mode: host\n    cap_add:\n      - NET_ADMIN\n${priv ? "    privileged: true\n" : ""}    volumes:\n      - /etc/flzx-agent:/etc/flzx-agent\n    environment:\n      FLZX_AGENT_ADDR: "${addr}"\n      FLZX_AGENT_SECRET: "${secret}"\nEOF\ncd /opt/docker/flzx-agent\ndocker compose -f docker-compose.yaml.new pull\nmv docker-compose.yaml.new docker-compose.yaml\ndocker compose run --rm --no-deps --entrypoint /bin/sh flzx-agent -c "rm -f /etc/flzx-agent/.uninstalled"\ndocker compose up -d\n)`;

    return {
      code: 0,
      msg: "操作成功",
      data: {
        script: `curl -fsSL --proto '=https' --proto-redir '=https' https://github.com/shanyang242/flzx/releases/latest/download/install.sh -o ./install.sh && curl -fsSL --proto '=https' --proto-redir '=https' https://github.com/shanyang242/flzx/releases/latest/download/install.sh.sha256 -o ./install.sh.sha256 && sha256sum -c ./install.sh.sha256 && chmod +x ./install.sh && ./install.sh -a '${addr}' -s '${secret}'`,
        docker: makeDocker(false),
        dockerPrivileged: makeDocker(true),
        dockerCompose: makeCompose(false),
        dockerComposePrivileged: makeCompose(true),
      },
      ts: Date.now(),
    };
  }

  if (bare === "network/port-link/candidates") {
    let body: {
      upstreamForwardId?: number;
      upstreamTargetIndex?: number;
    } = {};

    try {
      body = JSON.parse(key || "{}");
    } catch {
      body = {};
    }
    const snapshot = buildDemoNetworkSnapshot(book);
    const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
      id: number;
      name: string;
      remoteAddr?: string;
    }>;
    const visibleForwards = forwards;
    const upstream = visibleForwards.find(
      (item) => item.id === body.upstreamForwardId,
    );

    if (!upstream) {
      return {
        code: 403,
        msg: "无权操作该转发规则",
        data: null,
        ts: Date.now(),
      };
    }
    const targetParts = (upstream.remoteAddr || "")
      .split(/[,\n\r]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const targets = targetParts.map((raw, index) => {
      const match = /^\[?([^\]]+)\]?:(\d+)$/.exec(raw);

      return {
        index,
        raw,
        host: match?.[1] ?? raw,
        port: match ? Number(match[2]) : 0,
      };
    });
    const targetIndex = body.upstreamTargetIndex;
    const visibleForwardIds = new Set(visibleForwards.map((item) => item.id));
    const targetLinked =
      targetIndex != null &&
      snapshot.segments.some(
        (segment) =>
          segment.forwardId === upstream.id &&
          segment.target.index === targetIndex &&
          (segment.linkState === "linked" ||
            demoPortLinks.some(
              (marker) =>
                marker.upstreamForwardId === upstream.id &&
                marker.upstreamTargetIndex === targetIndex &&
                visibleForwardIds.has(marker.downstreamForwardId),
            )),
      );
    const seen = new Set<string>();
    const candidates: Array<Record<string, unknown>> = [];

    for (const segment of targetLinked ? [] : snapshot.segments) {
      const entry = segment.entry as {
        id: string;
        nodeId: number;
        nodeName: string;
        ip: string;
        addresses: string[];
        port: number;
        protocols: string[];
        tcpSupported: boolean;
      };

      if (seen.has(entry.id) || segment.forwardId === upstream.id) continue;
      seen.add(entry.id);
      const forward = visibleForwards.find(
        (item) => item.id === segment.forwardId,
      );

      candidates.push({
        entryId: entry.id,
        forwardId: segment.forwardId,
        forwardName: segment.forwardName,
        nodeId: entry.nodeId,
        nodeName: entry.nodeName,
        ip: entry.ip,
        addresses: entry.addresses,
        port: entry.port,
        protocols: entry.protocols,
        tcpSupported: entry.tcpSupported,
        remoteAddr: forward?.remoteAddr ?? "",
      });
    }

    return {
      code: 0,
      msg: "操作成功",
      data: { targets, candidates },
      ts: Date.now(),
    };
  }
  if (bare === "forward/target-label/set") {
    let body: { forwardId?: unknown; target?: unknown; ixEntry?: unknown } = {};

    try {
      body = JSON.parse(key || "{}");
    } catch {
      body = {};
    }
    if (
      typeof body.forwardId !== "number" ||
      typeof body.target !== "string" ||
      typeof body.ixEntry !== "boolean"
    ) {
      return {
        code: -1,
        msg: "请选择目标并指定标签状态",
        data: null,
        ts: Date.now(),
      };
    }
    const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
      id: number;
      remoteAddr?: string;
    }>;
    const visibleForwards = forwards;
    const forward = visibleForwards.find((item) => item.id === body.forwardId);

    if (!forward) {
      return {
        code: 403,
        msg: "无权操作该转发规则",
        data: null,
        ts: Date.now(),
      };
    }
    const parsed = normalizeDemoTarget(body.target);
    const configured = (forward.remoteAddr || "")
      .split(/[,\n\r]+/)
      .map((item) => normalizeDemoTarget(item))
      .filter((item): item is { host: string; port: number } => item !== null);

    if (
      !parsed ||
      !configured.some(
        (item) => item.host === parsed.host && item.port === parsed.port,
      )
    ) {
      return {
        code: -1,
        msg: "当前目标不存在或已变更",
        data: null,
        ts: Date.now(),
      };
    }
    demoForwardTargetLabels = demoForwardTargetLabels.filter(
      (item) =>
        !(
          item.forwardId === forward.id &&
          item.host === parsed.host &&
          item.port === parsed.port
        ),
    );
    if (body.ixEntry) {
      demoForwardTargetLabels.push({
        forwardId: forward.id,
        host: parsed.host,
        port: parsed.port,
      });
    }

    return {
      code: 0,
      msg: "操作成功",
      data: {
        forwardId: forward.id,
        target: formatDemoTargetHostPort(parsed.host, parsed.port),
        host: parsed.host,
        port: parsed.port,
        ixEntry: body.ixEntry,
      },
      ts: Date.now(),
    };
  }
  if (entries?.length && !write) {
    const hit = entries.find((e) => e.key === key) ?? entries[0];
    const cloned = structuredClone(hit.res);

    if (bare === "node/list" && Array.isArray(cloned.data)) {
      for (const n of cloned.data)
        n.version = demoAgent(n.id, n.version).version;
    }

    if (bare === "tunnel/list" && Array.isArray(cloned.data)) {
      const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
        tunnelId?: number;
        inFlow?: number;
        outFlow?: number;
      }>;

      for (const row of cloned.data as Array<Record<string, number>>) {
        const matching = forwards.filter((f) => f.tunnelId === row.id);

        row.inFlow = matching.reduce((sum, f) => sum + (f.inFlow ?? 0), 0);
        row.outFlow = matching.reduce((sum, f) => sum + (f.outFlow ?? 0), 0);
      }
    }
    if (bare === "node/list" && Array.isArray(cloned.data)) {
      const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
        tunnelId?: number;
        inFlow?: number;
        outFlow?: number;
      }>;
      const tunnels = (book["tunnel/list"]?.[0]?.res.data ?? []) as Array<{
        id: number;
        inNodeId?: Array<{ nodeId: number }>;
      }>;
      const visible = forwards;

      for (const row of cloned.data as Array<Record<string, number>>) {
        const nodeTunnelIds = new Set(
          tunnels
            .filter((t) => (t.inNodeId ?? []).some((n) => n.nodeId === row.id))
            .map((t) => t.id),
        );
        const matching = visible.filter((f) =>
          nodeTunnelIds.has(f.tunnelId ?? 0),
        );

        row.inFlow = matching.reduce((sum, f) => sum + (f.inFlow ?? 0), 0);
        row.outFlow = matching.reduce((sum, f) => sum + (f.outFlow ?? 0), 0);
      }
    }

    return shiftTimes(cloned, fixtures.recordedAt, delta);
  }
  if (write) {
    if (Date.now() - lastNotice > 4000) {
      lastNotice = Date.now();
      toast(t("演示站不会保存修改，刷新后还原"), {
        icon: "ℹ️",
        id: "demo-write",
      });
    }
    let echo: unknown = null;

    if (bare === "network/port-link/create") {
      const body = JSON.parse(key || "{}") as {
        upstreamForwardId?: number;
        upstreamTargetIndex?: number;
        downstreamEntryId?: string;
        upstreamTarget?: string;
        downstreamEntryAddress?: string;
      };
      const forwards = (book["forward/list"]?.[0]?.res.data ?? []) as Array<{
        id: number;
        remoteAddr?: string;
      }>;
      const visibleForwards = forwards;
      const upstream = visibleForwards.find(
        (item) => item.id === body.upstreamForwardId,
      );
      const match = /^f(\d+)-n(\d+)-p(\d+)$/.exec(body.downstreamEntryId ?? "");
      const downstreamForwardId = match ? Number(match[1]) : 0;
      const downstream = visibleForwards.find(
        (item) => item.id === downstreamForwardId,
      );

      if (
        !upstream ||
        !downstream ||
        upstream.id === downstream.id ||
        body.upstreamTargetIndex == null
      ) {
        return {
          code: -1,
          msg: "端口互联标记无效",
          data: null,
          ts: Date.now(),
        };
      }
      const parts = (upstream.remoteAddr || "")
        .split(/[,\n\r]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      const upstreamTarget = parts[body.upstreamTargetIndex] ?? "";
      const hasExpectedIdentity = Boolean(
        body.upstreamTarget || body.downstreamEntryAddress,
      );

      if (!upstreamTarget) {
        return {
          code: -1,
          msg: hasExpectedIdentity
            ? "当前目标端口已变化，请重新选择目标"
            : "当前目标端口不存在",
          data: null,
          ts: Date.now(),
        };
      }
      const normalizeDemoHostPort = (value: string) => {
        const match = /^\[?([^\]]+)\]?:(\d+)$/.exec(value.trim());

        return match
          ? `${match[1].toLowerCase()}:${Number(match[2])}`
          : value.trim().toLowerCase();
      };
      const formatDemoHostPort = (host: string, port: number) => {
        const trimmed = (host || "").trim().replace(/^\[|\]$/g, "");

        if (!trimmed) return "";
        if (!port) return trimmed;

        return trimmed.includes(":")
          ? `[${trimmed}]:${port}`
          : `${trimmed}:${port}`;
      };

      if (
        body.upstreamTarget &&
        normalizeDemoHostPort(body.upstreamTarget) !==
          normalizeDemoHostPort(upstreamTarget)
      ) {
        return {
          code: -1,
          msg: "当前目标端口已变化，请重新选择目标",
          data: null,
          ts: Date.now(),
        };
      }
      const snapshot = buildDemoNetworkSnapshot(book);
      const targetSegments = snapshot.segments.filter(
        (segment) =>
          segment.forwardId === upstream.id &&
          segment.target.index === body.upstreamTargetIndex,
      );

      if (
        targetSegments.length === 0 ||
        targetSegments.some((segment) => segment.linkState === "linked")
      ) {
        return {
          code: -1,
          msg: "该目标已有自动衔接，不能覆盖",
          data: null,
          ts: Date.now(),
        };
      }
      const downstreamEntry = snapshot.segments.find(
        (segment) => segment.entry.id === body.downstreamEntryId,
      );

      if (!downstreamEntry) {
        return {
          code: -1,
          msg: hasExpectedIdentity
            ? "下游入口端口已变化，请重新选择入口"
            : "下游入口端口不存在",
          data: null,
          ts: Date.now(),
        };
      }
      const currentEntryAddress = formatDemoHostPort(
        downstreamEntry.entry.ip || downstreamEntry.entry.addresses?.[0] || "",
        downstreamEntry.entry.port,
      );

      if (
        body.downstreamEntryAddress &&
        normalizeDemoHostPort(body.downstreamEntryAddress) !==
          normalizeDemoHostPort(currentEntryAddress)
      ) {
        return {
          code: -1,
          msg: "下游入口地址已变化，请重新选择入口",
          data: null,
          ts: Date.now(),
        };
      }
      const existing = demoPortLinks.find(
        (item) =>
          item.upstreamForwardId === upstream.id &&
          item.upstreamTargetIndex === body.upstreamTargetIndex,
      );

      if (existing) {
        return {
          code: -1,
          msg: "该目标已标记端口互联，每个目标只能指向一个下游入口",
          data: null,
          ts: Date.now(),
        };
      }
      const link: DemoPortLink = {
        id: demoNextPortLinkId++,
        upstreamForwardId: upstream.id,
        upstreamTargetIndex: body.upstreamTargetIndex,
        downstreamEntryId: body.downstreamEntryId ?? "",
        downstreamForwardId,
        upstreamTarget,
      };

      demoPortLinks.push(link);

      return {
        code: 0,
        msg: "操作成功",
        data: { id: link.id },
        ts: Date.now(),
      };
    }
    if (bare === "network/port-link/delete") {
      const body = JSON.parse(key || "{}") as { id?: number };
      const target = demoPortLinks.find((item) => item.id === body.id);

      if (!target) {
        return {
          code: -1,
          msg: "端口互联标记不存在",
          data: null,
          ts: Date.now(),
        };
      }
      demoPortLinks = demoPortLinks.filter((item) => item.id !== body.id);

      return { code: 0, msg: "操作成功", data: null, ts: Date.now() };
    }

    if (bare === "node/delete" || bare === "node/batch-delete") {
      const { ids, uninstall } = JSON.parse(key);
      const count = new Set(ids).size;

      echo =
        bare === "node/delete"
          ? { uninstall: uninstall ? "done" : undefined }
          : {
              deleted: count,
              failed: 0,
              uninstalled: uninstall ? count : 0,
              pending: 0,
              unsupported: 0,
            };
    }

    if (/^(save|create|update)$/.test(last)) {
      try {
        const body =
          typeof config.data === "string"
            ? JSON.parse(config.data)
            : config.data;

        echo = { id: Date.now() % 100000, ...body };
      } catch {
        echo = null;
      }
    }

    return { code: 0, msg: "操作成功", data: echo, ts: Date.now() };
  }

  // Not recorded: an empty answer most pages render as "nothing yet". The
  // CI check (scripts/demo/check.mjs) fails on this warning, so new pages
  // get recorded (scripts/demo/README.md).
  // eslint-disable-next-line no-console
  console.warn(`[demo] not recorded: ${bare}`);

  return { code: 0, msg: "操作成功", data: [], ts: Date.now() };
}

const demoAdapter: AxiosAdapter = async (config) => {
  const data = await answer(config);

  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config,
    request: {},
  } as AxiosResponse;
};

/** Answers the API in the browser and signs in as the demo admin. */
export function installDemo() {
  axios.defaults.adapter = demoAdapter;

  writeLoginSession(
    {
      userId: 1,
      name: "admin_user",
      expiresAt: 4102444800000,
    },
    false,
  );
}

/**
 * The node page gets live metrics over a WebSocket; the demo
 * plays plausible ones for the demo nodes instead.
 */
export function startDemoRealtime(
  onMessage: (m: Record<string, unknown>) => void,
) {
  let stopped = false;
  let timer = 0;
  const totals: Record<number, [number, number]> = {};

  void (async () => {
    fixtures ??= await loadFixtures();
    const nodes = (fixtures.admin["node/list"]?.[0]?.res.data ?? []) as Array<{
      id: number;
    }>;
    const tick = () => {
      if (stopped) return;
      const t = Date.now() / 1000;

      for (const n of nodes) {
        const wave = 0.5 + 0.5 * Math.sin(t / 40 + n.id);
        const inSpeed = Math.round(
          (8 + 40 * wave + 6 * Math.random()) * 131072,
        );
        const outSpeed = Math.round(inSpeed * (0.9 + 0.2 * Math.random()));
        const [inTotal, outTotal] = totals[n.id] ?? [
          n.id * 7.3e11,
          n.id * 6.9e11,
        ];

        totals[n.id] = [inTotal + inSpeed * 3, outTotal + outSpeed * 3];
        onMessage({ id: n.id, type: "status", data: 1 });
        onMessage({
          id: n.id,
          type: "metric",
          data: {
            cpuUsage: Math.round((6 + 30 * wave + 5 * Math.random()) * 10) / 10,
            memoryUsage: Math.round((32 + 12 * wave) * 10) / 10,
            diskUsage: 23.5,
            netInBytes: totals[n.id][0],
            netOutBytes: totals[n.id][1],
            netInSpeed: inSpeed,
            netOutSpeed: outSpeed,
            load1: Math.round((0.2 + 1.2 * wave) * 100) / 100,
            load5: Math.round((0.3 + wave) * 100) / 100,
            load15: Math.round((0.4 + 0.8 * wave) * 100) / 100,
            tcpConns: Math.round(120 + 500 * wave),
            udpConns: Math.round(12 + 50 * wave),
            uptime: 86400 * 21 + Math.round(t % 86400),
          },
        });
      }
      timer = window.setTimeout(tick, 3000);
    };

    tick();
  })();

  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}
