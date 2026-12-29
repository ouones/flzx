import type { Node, TunnelForm } from "./types";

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

  return errors;
};
