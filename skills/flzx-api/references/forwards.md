# 转发

管理员可查看和管理转发；普通用户仅能操作自己的规则及已授权隧道。所有本页接口使用 JSON POST。

`forward/list`、`forward/create` 和 `forward/update` 遇到内部存储错误时统一返回 `code=-2` 和「服务暂时不可用，请稍后重试」。端口冲突、配额不足等业务错误仍返回 `code=-1` 和具体提示。

| 路径 | 请求体 |
|------|--------|
| `/api/v1/forward/list` | `{}`，普通用户只返回自己的规则 |
| `/api/v1/forward/create` | 见下方配置 |
| `/api/v1/forward/update` | `id` 和需要保留的业务配置 |
| `/api/v1/forward/pause` | `{"id":1}` |
| `/api/v1/forward/resume` | `{"id":1}` |
| `/api/v1/forward/delete` | `{"id":1}` |
| `/api/v1/forward/force-delete` | `{"id":1}`，跳过常规节点删除确认，谨慎使用 |
| `/api/v1/forward/diagnose` | `{"forwardId":1}` |
| `/api/v1/forward/update-order` | 拖动使用 `move`，直接指定序号使用 `forwards`，见下文 |
| `/api/v1/forward/batch-delete` | `{"ids":[1,2]}` |
| `/api/v1/forward/batch-pause` | `{"ids":[1,2]}` |
| `/api/v1/forward/batch-resume` | `{"ids":[1,2]}` |
| `/api/v1/forward/batch-redeploy` | `{"ids":[1,2]}` |
| `/api/v1/forward/batch-change-tunnel` | `{"forwardIds":[1,2],"targetTunnelId":3}` |

批量接口的 `ids` 和 `forwardIds` 每次最多 100 项，按原数组长度检查后去重。先对全部 ID 去重再分批顺序提交。逐批合计成功、待同步、失败数并保留失败明细。响应不确定时停止后续批次并查询当前状态，避免重复写入。

## 调整转发顺序

网页拖动使用 `POST /api/v1/forward/update-order` 的 `move` 参数。按移动后的顺序提交受影响的规则，`expectedInx` 取自上次列表中该规则自己的 `inx`，允许负数和零。互换两条规则的示例如下。

```json
{"move":[{"id":24,"expectedInx":30},{"id":23,"expectedInx":7}]}
```

一次移动至少包含两个不同的 ID。后端在同一事务中核对权限和原序号，仅在所选规则当前占用的位置间调整顺序。旧序号重复且会影响排序时，按当前顺序整理涉及账号的序号。普通用户只能移动自己的规则。`code=403` 表示规则不可操作，`code=409` 表示原序号已变化。提交后重新读取列表，遇到冲突或响应不确定时请勿重发旧顺序。

直接指定序号的请求示例为 `{"forwards":[{"id":1,"inx":0}]}`。每次最多 2000 项，不能与 `move` 同时使用。`move` 表示一次整体移动，受 1 MiB 请求体限制。

## 单条请求去重（1.0.1 起）

创建、更新、删除和强制删除可附加 `Idempotency-Key` 请求头，取值为 16–128 个英文字母、数字、连字符或下划线。每次独立操作生成新标识，网络重发必须保留原标识和完全相同的请求体字节。所有写入仍需有效的网页会话，重试标识不提供授权。

同一主控进程按用户、角色和接口区分标识。内容相同的并发请求等待首次结果，内容不同则拒绝。成功和失败响应均可复用，省略标识沿用原行为。独立请求仍执行权限、配额和端口冲突校验。

结果最多保留 5 分钟，共用 2,048 个记录名额，满时优先淘汰已完成的旧记录。主控重启后不保留记录。超过 16 KiB 的响应只向首次请求返回原文，重复请求会提示刷新列表。结果未知时先查列表，勿自动重发写操作或改用强制删除。

## 创建与更新

```json
{"name":"示例转发","tunnelId":1,"remoteAddr":"example.com:443","inPort":30000,"strategy":"round"}
```

创建需要 `name`、有效的 `tunnelId` 和 `remoteAddr`。监听端口 `inPort` 取值为 `1–65535`，须落在所有入口服务器的共同允许区间内。创建时留空或传 `0` 可自动选口。没有共同的可用端口时返回错误。负数、小数及无法解析的端口均被拒绝。固定端口和自动选口都要避开同一入口服务器已被其他转发占用的端口。

编辑同一隧道上的规则时，留空、传 `0` 或省略 `inPort` 会保留每个入口的端口。列表中的 `inPort` 只代表第一个入口。只有希望所有入口统一使用某个端口时，才在更新时显式提交该端口。切换隧道时，显式传 `inPort: null` 或 `0` 会在目标隧道自动分配可用端口；省略 `inPort` 仍校验并沿用原端口；显式指定具体端口则严格校验目标隧道范围和占用。

`remoteAddr` 可用逗号或换行分隔多个目标；IPv6 目标使用 `[IPv6]:port`。普通用户的每个目标都必须解析为允许的公网地址；内网、回环、链路本地等地址会被拒绝。

显式目标顺序保留，同一域名的多个解析结果按稳定顺序下发。普通用户的运行中规则遇到临时 DNS 故障时，已校验的公网地址最多可沿用至上次解析成功后 1 分钟。新建、编辑、恢复仍需当前解析成功。域名不存在或返回不允许的地址时不会回退到旧地址。

`inIp` 只允许 IP，不含端口。多入口隧道不能设置转发专属监听 IP；普通用户还受入口服务器允许地址限制。

`strategy` 是多目标负载均衡策略，支持 `round`（轮询，默认）和 `hash`（IP 哈希）。可选 PROXY Protocol 字段 `proxyProtocolReceive`、`proxyProtocolSend` 应按实际上下游能力填写；不要为普通 TCP 转发自动开启。

规则归属创建时的当前登录用户，没有通过提交 `userId` 为另一用户创建规则的接口。管理员的规则不能假定为普通用户规则。

管理员代为迁移时，按规则所属用户检查目标隧道授权、到期时间、流量及规则名额。批量切换与重新下发分别返回已确认的 `successCount`、待同步的 `pendingCount` 和失败的 `failCount`。没有待同步项时可省略 `pendingCount`。旧监听清理失败会进入重试队列。

创建成功有时只返回空成功或 `warnings`，通过列表确认新规则和实际分配端口。更新前读取当前配置，保留未修改字段。用户配额与隧道授权见 [用户与配额](users-limits.md)。

列表中的 `inIp` 展示入口地址及端口，`listenIp` 表示单入口配置的监听 IP，默认监听或多入口时为空字符串。每条规则另返回 `addressGeo`，以规范化主机名（不含端口、IPv6 不含方括号）为键，值为 `{"countryCode":"HK","countrySource":"manual"}` 形式的归属地。只包含当前用户在该规则中本来可见的入口和目标地址；来源可为 `manual`、`auto`、`private` 或 `unknown`。手动归属地只覆盖该服务器明确作为入口的地址，或唯一归属于该服务器、未被共享的目标 IP；共享 IP 不扩散手动修正。旗帜展示不影响地址复制，复制内容仍只包含原地址和端口。归属地数据来自本地 DB-IP Country Lite，页面提供 DB-IP 署名链接。创建或更新期间，列表可能临时返回 `savePending: true`。连接中断后，应等该标记消失，再核对名称、隧道、目标、指定的端口及监听 IP、策略和 PROXY Protocol 配置。仅凭 `updatedTime` 变化无法确认保存成功。

重新下发启用的规则时检查所属账号和授权的状态、到期时间及剩余流量。迁移需由新版 Agent 明确确认旧计数快照。确认前原计费归属会保留，查看 `warnings` 并等待重试。主控和 Agent 均升级后，节点可在重启后补交待结算回执，主控按节点和回执编号去重，入账后再确认。每批成功、待同步和失败数之和应等于该批去重后的请求项数。

## 诊断、删除与流量

诊断返回结果不等于所有节点和最终应用始终可用，应报告具体失败步骤。调用诊断时用 `forwardId`，暂停/恢复/删除时用 `id`。

普通删除会处理节点服务。`POST /api/v1/forward/force-delete` 仅在用户明确接受只清除面板记录及潜在残留服务时使用，不能作为普通删除失败的自动替代。

删除接口成功后，未完成结算的入口仍保留原计费归属。节点恢复后可能补记原转发的流量。

`POST /api/v1/forward/reset-flow` 的请求体为 `{"id":1}`，仅管理员可调用。它是重置计数的写操作，不是查询。

列表的 `inFlow`、`outFlow` 分别为用户上传、下载的计费字节数，按隧道模式和倍率计算。`rawInFlow`、`rawOutFlow` 分别为用户上传、下载的原始字节数。重置规则流量会清零两组计数。批量操作即使 `code: 0` 也可能有未完成项，请检查三项计数、`failures` 和 `warnings`。

## 完整路径与网络快照

`POST /api/v1/network/snapshot` 返回当前登录身份可见的完整路径快照，请求体为 `{}` 或 `{"knownRevision":"..."}`。管理员返回 `scope: "full"`，普通用户只基于自己的规则构图并返回 `scope: "visible"`（页面统一展示「可见路径」），不返回未授权节点、隐藏规则或隐藏上下游。

响应 `data` 包含：

- `revision`：授权范围、规则、入口地址、目标解析、地区及状态计算出的版本。配置、端口、解析或授权变化都会改变版本；延迟结果不参与版本。
- `nodes`：可见受管服务器引用，只含 `id`、`name`、`status` 和可选地区字段 `countryCode`/`countrySource`/`countryName`，不含密钥、备注或管理地址。地区按主地址自动识别或管理员手动指定计算。
- `segments`：链路段，按「规则入口 × 配置目标 × 实际解析 IP」标识。`entry.id` 形如 `f<规则ID>-n<节点ID>-p<端口>`，`segment.id` 形如 `<entryId>-t<目标序号>-ip:<目标IP>:<目标端口>`（未解析域名使用 `host:<域名>:<端口>`）。字段包含规则/隧道引用、入口地址与协议 `protocols`/`tcpSupported`、原域名 `target.host` 与实际目标 `target.ip`、可选唯一归属 `target.nodeId`、`linkState`（`linked`/`terminal`/`ambiguous`/`unresolved`）和暂停状态。`entry` 与 `target` 都带 `countryCode`/`countrySource`：入口按实际监听地址并优先使用所属服务器的手动地区；目标唯一命中下游入口时继承该入口地区，否则只在 IP 唯一归属一台服务器时继承手动地区，共享 IP 不扩散手动修正，内网和未知分别返回 `private`/`unknown`。
- `links`：仅将上游 `upstreamSegmentId` 指向唯一命中的下游入口 `entryId`；多入口或域名歧义、协议不兼容时不建立关联。
- `results`：以段引用为键的当前状态（`untested`/`ok`/`timeout`/`failed`/`busy`/`expired`/`paused`/`offline`/`unsupported`）、可空 `latencyMs` 和时间戳。

服务端按当前快照重新校验权限；不要复用旧账号或旧版本的段标识。快照不可用时仍可使用原有转发列表和规则管理接口。

## 单段快速刷新与延迟状态

`POST /api/v1/network/refresh` 只刷新当前快照中的一个已授权链路段，请求体为 `{"forwardId":1,"segmentId":"...","revision":"..."}`。服务端不接受客户端指定探测地址，而是从规则和目标段标识重新解析当前有效目标，并复核规则所属账号、隧道授权、配额、规则和隧道状态、节点在线情况与已校验目标。

- 成功响应的 `data` 为 `{"revision":"...","segmentId":"...","result":{...}}`，其中 `result` 与快照 `results` 中的结构一致。
- `revision` 过期或探测期间配置变化返回业务码 `409`，应重新读取 `/api/v1/network/snapshot`；伪造或越权段统一返回「转发或段不存在」，不派发探测。
- 快速刷新每个目标只做一次 TCP 建连（与自动调度复用结果）；原 `/api/v1/forward/diagnose` 完整诊断仍测四次。重复刷新在途同一目标会合并为一次探测，并按账号限流（超过每分钟 30 次返回 `429`）。
- 延迟状态为 `untested`/`ok`/`timeout`/`failed`/`busy`/`expired`/`paused`/`offline`/`unsupported`；`latencyMs` 在无有效数值时为 `null`。失败会立即替换旧值；默认连续两个当前检测周期无新结果过期；暂停、离线、撤权、配额用尽或仅 UDP 段隐藏旧数值并按对应状态返回，恢复后等待新结果。旧节点只返回汇总错误时归类为 `failed`，不推断为超时。
- 未接入面板的外部目标仍按原权限检测；`paused`/`offline`/`unsupported` 段返回对应状态且不派发探测。
