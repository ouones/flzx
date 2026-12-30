import type { Node, TunnelForm } from "./types";

import { normalizeListenIPLiteral } from "../forward/target-format.ts";

export const createTunnelFormDefaults = (): TunnelForm => {
  return {
    name: "",
    type: 1,
    inNodeId: [],
    inIp: "",
    ipPreference: "",
    status: 1,
  };
};

export const validateTunnelForm = (
  form: TunnelForm,
  nodes: Node[],
  isEdit = false,
): Record<string, string> => {
  const errors: Record<string, string> = {};

  if (!form.name.trim()) {
    errors.name = "请输入隧道名称";
  } else if (form.name.length < 2 || form.name.length > 50) {
    errors.name = "隧道名称长度应在2-50个字符之间";
  }

  if (!form.inNodeId || form.inNodeId.length === 0) {
    errors.inNodeId = "请至少选择一个入口服务器";
  } else if (!isEdit) {
    // Only enforce online check for new tunnels. During edit the backend
    // allows existing offline nodes (user may be removing them).
    const offlineInNodes = form.inNodeId.filter((item) => {
      const node = nodes.find((n) => n.id === item.nodeId);

      return node && node.status !== 1;
    });

    if (offlineInNodes.length > 0) {
      errors.inNodeId = "所有入口服务器必须在线";
    }
  }

  const inIpLines = (form.inIp || "")
    .split(/[\r\n,]+/)
    .map((line) => line.trim())
    .filter((line) => line);

  for (const line of inIpLines) {
    const parsed = normalizeListenIPLiteral(line);

    if (!parsed.ok) {
      errors.inIp = "入口IP只接受IPv4或IPv6地址，不支持域名或非法地址";
      break;
    }
  }

  return errors;
};
