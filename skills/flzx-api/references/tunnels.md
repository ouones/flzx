# 隧道

普通用户只调用 `POST /api/v1/tunnel/user/tunnel` 查询已授权线路。以下隧道管理接口需要管理员。

| 路径 | 请求体 |
|------|--------|
| `/api/v1/tunnel/list` | `{}` |
| `/api/v1/tunnel/get` | `{"id":1}` |
| `/api/v1/tunnel/create` | 完整线路配置 |
| `/api/v1/tunnel/update` | `id` 加完整线路配置 |
| `/api/v1/tunnel/diagnose` | `{"tunnelId":1}` |
| `/api/v1/tunnel/batch-redeploy` | `{"ids":[1,2]}`，结果分为 `successCount`、`pendingCount`（缺省 0）、`failCount`，离线入口见 `warnings` |
| `/api/v1/tunnel/update-order` | `{"tunnels":[{"id":1,"inx":0}]}` |
| `/api/v1/tunnel/delete-preview` | `{"id":1}`，返回关联规则及 `previewVersion` |
| `/api/v1/tunnel/delete` | `{"id":1}`，仅删除空隧道 |
| `/api/v1/tunnel/batch-delete` | `{"ids":[1,2]}`，逐项检查，只删除空隧道 |
| `/api/v1/tunnel/delete-with-forwards` | `{"id":1,"action":"replace","targetTunnelId":2,"previewVersion":"预览原值"}` |
| `/api/v1/tunnel/batch-delete-preview` | `{"ids":[1,2]}`，逐项返回 `tunnelId` 和 `previewVersion` |
| `/api/v1/tunnel/batch-delete-with-forwards` | `{"ids":[1,2],"action":"delete_empty","previewVersions":{"1":"原值一","2":"原值二"}}`，迁移时另传 `targetTunnelId` |

可用线路和 `/api/v1/user/package` 的 `tunnels` 列表返回 `portRanges`，即所有入口服务器允许端口的交集。每段为包含两端的 `{"min":30000,"max":30010}`，单个端口的两端相等。空数组表示没有共同端口。非空时保留兼容字段 `portRangeMin` 和 `portRangeMax`，其中可能夹有不可用的端口。实际空闲情况以保存时校验为准。

批量预览、删除和重新下发每次最多提交 100 个 `ids`，按原数组长度检查后去重。跨批操作先去重，再逐批预览并汇总。替换目标不得出现在任意批次的删除列表中。预览不完整时不要执行删除，写请求中断后先核对已处理结果。

## 线路结构

- 仅支持单跳端口转发（`type: 1`），由节点侧 `realm` 内核承载，至少配置一个入口服务器。`type: 2`（多跳加密隧道）已移除，提交会被拒绝。
- `inNodeId` 是入口节点对象数组，不是单个数字；每个节点对象传入 `nodeId`（可选 `strategy`，默认 `"round"`）。
- 创建/重部署前检查所需节点是否在线，所选节点的端口范围是否可用。修改入口节点可能重下发关联转发并清理移除节点上的旧配置。
- `inIp` 为可选入口地址列表（每行/逗号一个），只接受 IPv4 或 IPv6，拒绝域名和非法地址；留空或未提供时由入口服务器的 `serverIpV4`/`serverIpV6`（缺省时使用 IP 字面量形式的 `serverIp`，按 `ipPreference` 排序）自动生成，服务器的域名地址不会作为入口 IP。更新隧道时入口 IP 始终按入口服务器地址重新生成。

端口转发示例：

```json
{"name":"入口端口转发","type":1,"inNodeId":[{"nodeId":1}]}
```

更新时先 `/get`，保留未变更的入口节点、状态和 IP 偏好。不要只发送 `id` 和名称。创建和编辑不再需要计费模式、倍率、限速、配额或到期字段；旧客户端发送的 `flow`、`trafficRatio` 等字段会被忽略。

## 真实流量与删除

隧道列表的 `inFlow`、`outFlow` 是该隧道下各规则入口端口的真实上传与下载字节合计，不套用计费倍率。`POST /api/v1/tunnel/reset-flow` 只清零该隧道的累计值并保留历史趋势和规则状态。隧道创建与编辑不接受计费模式、倍率、限速、配额或到期配置。

删除隧道时，面板会记录关联转发的节点和原服务标识。节点离线或清理失败时，上线和定时任务会重试。删除请求成功后，离线节点可能仍在等待清理。

使用 `replace` 时先核对每条规则所属用户对目标隧道的授权。迁移失败时保留源隧道，返回失败明细。成功迁移后，清理失败的旧监听也会进入重试队列。

删除前调用预览。空隧道用 `delete_empty`。保留规则时用 `replace` 并确认目标线路的权限、端口和配置兼容。仅在用户明确要求连规则一起删除时使用 `delete_forwards`。

提交时原样回传预览版本。批量请求按本批 ID 从预览的 `items` 中组装 `previewVersions`，先核对 ID 无缺失、重复或多余项。版本覆盖全部关联规则 ID，界面显示的样例只是其中一部分。关联规则变化时，单条处理接口返回业务码 `409`，批量接口在 `failures` 中列出冲突项。对冲突项重新预览并确认后再提交。
