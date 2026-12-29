import type { GeoLocation } from "@/lib/regions";

export interface NodeApiItem {
  id: number;
  name: string;
  status: number;
  inx?: number;
  countryOverride?: string | null;
  countryCode?: string;
  countrySource?: string;
  /** Why the agent cannot use nftables (no permission, not installed). */
  nftError?: string;
  remark?: string;
  expiryTime?: number;
  renewalCycle?: string;
  expiryReminderDismissed?: number;
  syncError?: string;
  inFlow?: number;
  outFlow?: number;
  [key: string]: unknown;
}

export interface TunnelApiItem {
  id: number;
  name: string;
  type: number;
  status: number;
  flow?: number;
  trafficRatio?: number;
  inIp?: string;
  ipPreference?: string;
  inNodeId?: TunnelChainNodePayload[];
  entryNodeId: number;
  inx?: number;
  inFlow?: number;
  outFlow?: number;
  [key: string]: unknown;
}

export interface ForwardApiItem {
  id: number;
  name: string;
  status: number;
  tunnelName?: string;
  tunnelTrafficRatio?: number;
  inIp?: string;
  listenIp?: string;
  savePending?: boolean;
  strategy?: string;
  inPort?: number;
  remoteAddr?: string;
  addressGeo?: Record<string, GeoLocation>;
  inFlow?: number;
  outFlow?: number;
  rawInFlow?: number;
  rawOutFlow?: number;
  userId?: number;
  tunnelId?: number;
  proxyProtocol?: number;
  proxyProtocolReceive?: number;
  proxyProtocolSend?: number;
  updatedTime?: number;
  inx?: number;
  [key: string]: unknown;
}

export interface PortRange {
  min: number;
  max: number;
}

export interface UserTunnelApiItem {
  portRanges?: PortRange[];
  portRangeMin?: number;
  portRangeMax?: number;
  id: number;
  name: string;
  tunnelId?: number;
  tunnelName?: string;
  inNodePortSta?: number;
  inNodePortEnd?: number;
  [key: string]: unknown;
}

export interface UserTunnelPermissionApiItem {
  id: number;
  userId: number;
  tunnelId: number;
  tunnelName: string;
  status: number;
  flow: number;
  flowMiB?: number;
  flowLimitBytes?: number;
  num: number;
  forwardCount?: number;
  expTime: number;
  flowResetTime: number;
  inFlow: number;
  outFlow: number;
  tunnelFlow?: number;
  overQuota?: boolean;
  expired?: boolean;
  [key: string]: unknown;
}

export interface UserTunnelAssignPayload {
  userId: number;
  tunnelId: number;
  flow: number;
  flowMiB: number;
  num: number;
  expTime: number;
  flowResetTime: number;
  status?: number;
}

export interface UserTunnelUpdatePayload {
  id: number;
  flow: number;
  flowMiB: number;
  num: number;
  expTime: number;
  flowResetTime: number;
  status?: number;
}

export interface StatisticsFlowApiItem {
  id?: number;
  userId?: number;
  flow: number;
  inFlow?: number;
  outFlow?: number;
  totalFlow?: number;
  time: string;
  timestamp?: number;
  [key: string]: unknown;
}

export interface TunnelDiagnosisApiItem {
  success: boolean;
  description: string;
  nodeName: string;
  nodeId: string;
  targetIp: string;
  targetPort?: number;
  message?: string;
  averageTime?: number;
  packetLoss?: number;
  fromChainType?: number;
  [key: string]: unknown;
}

export interface TunnelDiagnosisApiData {
  tunnelName: string;
  tunnelType: string;
  timestamp: number;
  results: TunnelDiagnosisApiItem[];
}

export interface ForwardDiagnosisApiData {
  forwardName: string;
  timestamp: number;
  results: TunnelDiagnosisApiItem[];
}

export interface NodeBatchDeleteResult {
  deleted: number;
  failed: number;
  uninstalled: number;
  pending: number;
  unsupported: number;
  warnings?: string[];
}

export interface BatchOperationResult {
  successCount: number;
  failCount: number;
  pendingCount?: number;
  warnings?: string[];
  failures?: BatchOperationFailure[];
  [key: string]: unknown;
}

export interface BatchOperationFailure {
  id?: number;
  name?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface TunnelDeletePreviewForwardApiItem {
  id: number;
  name: string;
  userId: number;
  userName: string;
  inPort: number;
  [key: string]: unknown;
}

export interface TunnelDeletePreviewApiData {
  previewVersion: string;
  tunnelId: number;
  tunnelName: string;
  forwardCount: number;
  sampleForwards: TunnelDeletePreviewForwardApiItem[];
  [key: string]: unknown;
}

export interface TunnelBatchDeletePreviewApiData {
  tunnelCount: number;
  totalForwardCount: number;
  items: TunnelDeletePreviewApiData[];
  [key: string]: unknown;
}

export interface TunnelDeleteWithForwardsApiData {
  forwardCount: number;
  migratedCount: number;
  deletedForwardCount: number;
  portAdjustedCount: number;
  warnings?: string[];
  [key: string]: unknown;
}

export interface TunnelBatchDeleteWithForwardsApiData {
  successCount: number;
  failCount: number;
  failures?: BatchOperationFailure[];
  deletedForwardCount: number;
  migratedCount: number;
  portAdjustedCount: number;
  warnings?: string[];
  [key: string]: unknown;
}

export interface NodeMutationPayload {
  id?: number | null;
  name?: string;
  status?: number;
  inx?: number;
  remark?: string;
  expiryTime?: number;
  /** "month", "quarter", "year", "<n>m" or "<n>y"; "" for none. */
  renewalCycle?: string;
  serverIp?: string;
  serverIpV4?: string;
  serverIpV6?: string;
  extraIPs?: string;
  port?: string;
  tcpListenAddr?: string;
  udpListenAddr?: string;
  blockHttp?: boolean;
  blockTls?: boolean;
  blockSocks?: boolean;
  interfaceName?: string;
  countryOverride?: string;
}

export interface TunnelChainNodePayload {
  nodeId: number;
  strategy?: string;
  chainType?: number;
  inx?: number;
}

export interface TunnelMutationPayload {
  id?: number;
  name?: string;
  type?: number;
  status?: number;
  flow?: number;
  trafficRatio?: number;
  inIp?: string;
  ipPreference?: string;
  inNodeId?: TunnelChainNodePayload[];
}

export interface ForwardMutationPayload {
  id?: number;
  name?: string;
  status?: number;
  tunnelId?: number | null;
  inIp?: string;
  inPort?: number | null;
  remoteAddr?: string;
  strategy?: string;
  proxyProtocol?: number;
  proxyProtocolReceive?: number;
  proxyProtocolSend?: number;
}

export interface UpdatePasswordPayload {
  currentPassword: string;
  newPassword: string;
  newUsername?: string;
}

export interface NetworkNodeApiItem {
  id: number;
  name: string;
  status: number;
  countryCode?: string;
  countrySource?: string;
  countryName?: string;
}

export interface NetworkExternalNodeApiItem {
  id: string;
  host: string;
  ip: string;
  ports: number[];
  countryCode?: string;
  countrySource?: string;
  countryName?: string;
}

export interface NetworkEntryApiItem {
  id: string;
  forwardId: number;
  nodeId: number;
  nodeName: string;
  ip: string;
  addresses: string[];
  port: number;
  bindIp: string;
  wildcard: boolean;
  protocols: string[];
  tcpSupported: boolean;
  countryCode?: string;
  countrySource?: string;
}

export interface NetworkTargetApiItem {
  index: number;
  count: number;
  host: string;
  raw: string;
  ip: string;
  port: number;
  kind: "ip" | "domain";
  nodeId?: number | null;
  managed?: boolean;
  externalNodeId?: string;
  countryCode?: string;
  countrySource?: string;
  countryName?: string;
  resolutionSource?: string;
  ixEntry?: boolean;
}

export interface NetworkSegmentApiItem {
  id: string;
  forwardId: number;
  forwardName: string;
  tunnelId: number;
  tunnelName: string;
  userId?: number;
  userName?: string;
  strategy: string;
  status: number;
  paused: boolean;
  savePending?: boolean;
  entry: NetworkEntryApiItem;
  target: NetworkTargetApiItem;
  linkState: "linked" | "terminal" | "ambiguous" | "unresolved";
  resolvedCount: number;
  protocols: string[];
  tcpSupported: boolean;
}

export interface NetworkLinkApiItem {
  upstreamSegmentId: string;
  entryId: string;
  forwardId: number;
  source?: "auto" | "manual";
  markerId?: number;
  upstreamForwardId?: number;
  upstreamTargetIndex?: number;
  upstreamTarget?: string;
}

export interface NetworkPortLinkTargetApiItem {
  index: number;
  raw: string;
  host: string;
  port: number;
}

export interface NetworkPortLinkCandidateApiItem {
  entryId: string;
  forwardId: number;
  forwardName: string;
  nodeId: number;
  nodeName: string;
  ip: string;
  addresses: string[];
  port: number;
  protocols: string[];
  tcpSupported: boolean;
  remoteAddr?: string;
}

export interface NetworkPortLinkCandidatesApiData {
  targets: NetworkPortLinkTargetApiItem[];
  candidates: NetworkPortLinkCandidateApiItem[];
}

export interface NetworkSegmentResultApiItem {
  status:
    | "untested"
    | "ok"
    | "timeout"
    | "failed"
    | "busy"
    | "expired"
    | "paused"
    | "offline"
    | "unsupported";
  latencyMs: number | null;
  checkedAt?: number;
  expiresAt?: number;
  message?: string;
}

export interface NetworkSnapshotApiData {
  revision: string;
  scope: "full" | "visible";
  generatedAt: number;
  nodes: NetworkNodeApiItem[];
  externalNodes?: NetworkExternalNodeApiItem[];
  segments: NetworkSegmentApiItem[];
  links: NetworkLinkApiItem[];
  results: Record<string, NetworkSegmentResultApiItem>;
}

export interface NetworkRefreshApiData {
  revision: string;
  segmentId: string;
  result: NetworkSegmentResultApiItem;
}
