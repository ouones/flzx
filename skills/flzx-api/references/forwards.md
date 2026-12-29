# 转发

管理员可查看和管理全部转发规则。所有本页接口使用 JSON POST。

`forward/list`、`forward/create` 和 `forward/update` 遇到内部存储错误时统一返回 `code=-2` 和「服务暂时不可用，请稍后重试」。端口冲突、隧道或授权不可用等业务错误仍返回 `code=-1` 和具体提示。

| 路径 | 请求体 |
|------|--------|
| `/api/v1/forward/list` | `{}`，返回全部规则 |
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
| `/api/v1/network/port-link/candidates` | `{"upstreamForwardId":1,"upstreamTargetIndex":0}`，可省略目标序号只取目标列表 |
| `/api/v1/network/port-link/create` | `{"upstreamForwardId":1,"upstreamTargetIndex":0,"downstreamEntryId":"f2-n3-p30001","upstreamTarget":"198.51.100.12:20001","downstreamEntryAddress":"192.0.2.150:30001"}`，后两个身份字段可省略 |
| `/api/v1/network/port-link/delete` | `{"id":1}`，或 `{"upstreamForwardId":1,"upstreamTargetIndex":0}` |
| `/api/v1/forward/target-label/set` | `{"forwardId":1,"target":"198.51.100.12:20001","ixEntry":true}`，单个已配置目标标记或取消「IX 入口」 |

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

同一主控进程按管理接口区分标识。内容相同的并发请求等待首次结果，内容不同则拒绝。成功和失败响应均可复用，省略标识沿用原行为。独立请求仍执行权限、配额和端口冲突校验。

结果最多保留 5 分钟，共用 2,048 个记录名额，满时优先淘汰已完成的旧记录。主控重启后不保留记录。超过 16 KiB 的响应只向首次请求返回原文，重复请求会提示刷新列表。结果未知时先查列表，勿自动重发写操作或改用强制删除。

## 创建与更新

```json
{"name":"示例转发","tunnelId":1,"remoteAddr":"192.0.2.1:443","inPort":30000,"strategy":"round"}
```

创建需要 `name`、有效的 `tunnelId` 和 `remoteAddr`。监听端口 `inPort` 取值为 `1–65535`，须落在所有入口服务器的共同允许区间内。创建时留空或传 `0` 可自动选口。没有共同的可用端口时返回错误。负数、小数及无法解析的端口均被拒绝。固定端口和自动选口都要避开同一入口服务器已被其他转发占用的端口。

编辑同一隧道上的规则时，留空、传 `0` 或省略 `inPort` 会保留每个入口的端口。列表中的 `inPort` 只代表第一个入口。只有希望所有入口统一使用某个端口时，才在更新时显式提交该端口。切换隧道时，显式传 `inPort: null` 或 `0` 会在目标隧道自动分配可用端口；省略 `inPort` 仍校验并沿用原端口；显式指定具体端口则严格校验目标隧道范围和占用。

`remoteAddr` 可用逗号或换行分隔多个目标。每个目标必须是带显式端口的 IPv4 或 IPv6 地址：IPv4 写作 `192.0.2.1:443`，IPv6 写作 `[2001:db8::1]:443`（必须带方括号），端口范围为 `1–65535`。域名、非法 IP、缺少端口、端口越界、IPv6 缺少方括号、方括号内不是 IPv6 等情况都会被拒绝并返回原因；规则内任一目标无效时整条规则不保存、不下发。直接请求、表单和导入使用同一校验规则。IPv4-mapped IPv6 地址会规范为对应的 IPv4 地址，IPv6 会规范为小写压缩形式；目标顺序保持不变。普通用户的目标仍须为允许的公网地址；内网、回环、链路本地等地址会被拒绝。

`inIp` 可选，用于在单入口隧道上从入口服务器的 IPv4/IPv6 地址中选择监听地址；只接受 IPv4 或 IPv6 字面量，不含端口、域名、未指定地址或区域标识，且必须是所选隧道受管入口服务器的地址（管理员与普通用户同样限制归属）。留空时入口 IP 自动取自所选隧道的受管入口服务器（仅 IPv4/IPv6，服务器的通用地址为域名时不会被用作入口）。多入口隧道不能设置转发专属监听 IP；编辑时省略 `inIp` 保留原值，传空字符串清除显式监听地址；切换隧道时显式监听地址清空。无效值整条规则不保存、不下发，编辑失败保留原规则。

`strategy` 是多目标负载均衡策略，支持 `round`（轮询，默认）和 `hash`（IP 哈希）。可选 PROXY Protocol 字段 `proxyProtocolReceive`、`proxyProtocolSend` 应按实际上下游能力填写；不要为普通 TCP 转发自动开启。

规则不再关联普通用户、角色或隧道授权，也没有提交 `userId` 的接口。

批量切换与重新下发分别返回已确认的 `successCount`、待同步的 `pendingCount` 和失败的 `failCount`。没有待同步项时可省略 `pendingCount`。旧监听清理失败会进入重试队列。

创建成功有时只返回空成功或 `warnings`，通过列表确认新规则和实际分配端口。更新前读取当前配置，保留未修改字段。用户配额与隧道授权见 [用户与配额](users-limits.md)。

列表中的 `inIp` 按每个入口展示实际 IP 和端口（IPv4 为 `203.0.113.10:30001`，IPv6 入口带方括号为 `[2001:db8::10]:32002`，多入口不同实际端口分别列出，如 `198.51.100.21:30012,[2001:db8::22]:32001`），`listenIp` 表示单入口配置的监听 IP，默认监听或多入口时为空字符串。每条规则另返回 `addressGeo`，以规范化主机名（不含端口、IPv6 不含方括号）为键，值为 `{"countryCode":"HK","countrySource":"manual"}` 形式的归属地。只包含当前用户在该规则中本来可见的入口和目标地址；来源可为 `manual`、`auto`、`private` 或 `unknown`。普通用户只使用授权范围内（其可见规则入口节点）的手动归属地，隐藏节点的手动国家码不会通过目标唯一归属或监听地址旁路泄露；手动归属地覆盖其明确作为入口的地址，以及唯一归属于授权节点且未被共享的目标 IP，共享 IP 不扩散手动修正。旗帜展示不影响地址复制，复制内容仍只包含原地址和端口。归属地数据来自随镜像打包的本地 DB-IP Country Lite 2026-12（IP Geolocation by DB-IP，https://db-ip.com，CC BY 4.0），页面提供 DB-IP 署名链接。创建或更新期间，列表可能临时返回 `savePending: true`。连接中断后，应等该标记消失，再核对名称、隧道、目标、指定的端口及监听 IP、策略和 PROXY Protocol 配置。仅凭 `updatedTime` 变化无法确认保存成功。

重新下发启用的规则时检查隧道启用状态；流量或到期条件不再影响停用。迁移需由新版 Agent 明确确认旧计数快照。确认前原转发归属会保留，查看 `warnings` 并等待重试。主控和 Agent 均升级后，节点可在重启后补交待结算回执，主控按节点和回执编号去重，入账后再确认。每批成功、待同步和失败数之和应等于该批去重后的请求项数。

## 诊断、删除与流量

诊断返回结果不等于所有节点和最终应用始终可用，应报告具体失败步骤。调用诊断时用 `forwardId`，暂停/恢复/删除时用 `id`。

普通删除会处理节点服务。`POST /api/v1/forward/force-delete` 仅在用户明确接受只清除面板记录及潜在残留服务时使用，不能作为普通删除失败的自动替代。

删除接口成功后，未完成结算的入口保留原转发归属。节点恢复后可能补记删除前的真实流量。

`POST /api/v1/forward/reset-flow` 的请求体为 `{"id":1}`，仅管理员可调用。它只清零该规则的累计真实上传/下载并让规则从重置点重新累计，不改变规则状态，不影响其他服务器、隧道或规则，也不清除历史趋势桶。服务器和隧道分别用 `POST /api/v1/node/reset-flow`、`POST /api/v1/tunnel/reset-flow`，请求体同样为 `{"id":1}`，仅管理员可调用。

列表的 `inFlow`、`outFlow` 分别是入口端口采集的真实上传（进入入口端口发往目标）和真实下载（目标返回）字节数，不乘隧道模式和倍率，也不依赖用户结算记录。多入口规则由各入口节点分别采集后汇总。重置规则只清零该规则这两个累计字段，不改变节点上报基线，不会重复计入重置前的字节，也不改变历史趋势桶和服务器、隧道累计。批量操作即使 `code: 0` 也可能有未完成项，请检查三项计数、`failures` 和 `warnings`。

## 完整路径与网络快照

`POST /api/v1/network/snapshot` 返回当前登录身份可见的完整路径快照，请求体为 `{}`；可附带 `knownRevision`，但服务端仍按当前授权和配置返回完整快照及最新 `revision`。管理员返回 `scope: "full"`，普通用户只基于自己的规则构图并返回 `scope: "visible"`（页面统一展示「可见路径」），不返回未授权节点、隐藏规则、隐藏上下游或隐藏服务器的手动地区。目标只按配置的 IPv4/IPv6 地址和端口构图，不再对转发地址发起域名解析；无效的旧目标不会解析或关联。查询快照不会改写原规则。快照返回全部可见段，不分页，服务端未设置段数上限。界面单次最多渲染 200 条入口或地球明细成员，超出时提示使用搜索或地图筛选缩小范围；这是前端展示上限，不代表快照生成、建模、筛选和排序不随规则数增长，也不保证所有设备在超大规则集下可即时完成。

响应 `data` 包含：

- `revision`：授权范围、规则、入口地址、目标地址、地区及状态计算出的版本。配置、端口、目标或授权状态变化会改变版本；未导致资格变化的流量累计上报和延迟结果不参与版本。
- `nodes`：可见受管服务器引用，只含 `id`、`name`、`status` 和可选地区字段 `countryCode`/`countrySource`/`countryName`，不含密钥、备注或管理地址。地区按主地址自动识别或管理员手动指定计算。服务器总数和在线率只统计此数组。
- `externalNodes`：当前可见规则引用、未接入受管服务器的外部节点列表，含 `id`、`host`、`ip`、合并后的 `ports` 和可选地区字段 `countryCode`/`countrySource`/`countryName`。同一外部 IP 的多个端口共用一个节点，内网或地区未知的节点仍保留但不猜测位置；只从当前账号可见规则构建，不推断外部节点之间的转发关系。
- `segments`：链路段，按「规则入口 × 配置目标 × 实际 IP」标识。`entry.id` 形如 `f<规则ID>-n<节点ID>-p<端口>`，`segment.id` 形如 `<entryId>-t<目标序号>-ip:<目标IP>:<目标端口>`（旧数据中的无效目标使用 `host:<原值>:<端口>` 并保持 `unresolved`）。字段包含规则/隧道引用、入口地址与协议 `protocols`/`tcpSupported`、目标地址 `target.host` 与 `target.ip`、可选唯一归属 `target.nodeId`、`target.managed`（目标是否为可见受管服务器地址）、未接入受管节点时的 `target.externalNodeId`、`linkState`（`linked`/`terminal`/`ambiguous`/`unresolved`）和暂停状态。`target.ixEntry` 在用户为该规则的该配置目标标记「IX 入口」时为 `true`，与 `managed`/外部节点类型、链路状态、探测和计费互相独立；同一配置目标和端口的段带同一标记。标签不属于转发配置，不改变 `revision`、探测结果、链接或计费。`entry` 与 `target` 都带 `countryCode`/`countrySource`，`target` 另可带 `countryName`：入口按实际监听地址并优先使用所属服务器的手动地区；目标按每个实际 IP 定位，仅在唯一命中一个带手动地区的下游入口，或 IP 唯一归属一台可见服务器时继承手动地区，共享 IP 不扩散手动修正，内网和未知分别返回 `private`/`unknown`。`target.host`/`target.raw` 使用规范化后的目标地址和端口，`target.kind` 为 `ip`；`target.ip` 与 `target.host` 一致，旧数据中的无效目标保留 `host:<原值>` 段并标记 `unresolved`，不再解析域名或关联。入口实际监听与 realm 渲染对齐：未绑定规则地址时按服务器 TCP/UDP 监听地址分别计算，TCP 与 UDP、IPv4 与 IPv6 分开匹配（`0.0.0.0` 不覆盖 IPv6，`::` 覆盖双栈）。链协议兼容：旧库中的 `tls`/`wss`/`mtls`/`mwss`/`mtcp`/`kcp` 以及旧 API 可能写入的裸 `tcp`/`udp` 均按 realm 自统一内核以来的实际行为保持 TCP+UDP，不因升级重下发关闭协议；只有显式标记 `tcp-only`/`udp-only` 才只监听、报告、探测并计量对应协议。当前界面和隧道保存接口不提供链协议设置（保存会清空为默认双协议）；显式单协议属于数据库 `chain_tunnel.protocol` 的运维/迁移配置，设置后需重新下发，后续编辑保存隧道会恢复为默认双协议。
- `links`：将上游 `upstreamSegmentId` 指向下游入口 `entryId`。自动匹配的关联 `source` 为 `auto`；手动端口互联标记的 `source` 为 `manual`，并带 `markerId`、`upstreamForwardId`、`upstreamTargetIndex`（目标序号从 0 开始）和 `upstreamTarget`（上游目标 `主机:端口`）。手动标记不改变段的自动 `linkState`，不生成地球节点或线路，也不生成探测结果；多入口歧义、协议不兼容时不建立自动关联。若规则目标或自动衔接后续变化使自动边与合法手动标记组成环，快照保留自动边并压制会形成环的手动边；纯自动关联形成的环保持原有折叠展示语义。
- `results`：以段引用为键的当前状态（`untested`/`ok`/`timeout`/`failed`/`busy`/`expired`/`paused`/`offline`/`unsupported`）、可空 `latencyMs` 和时间戳。

服务端按当前快照重新校验权限；不要复用旧账号或旧版本的段标识。快照不可用时仍可使用原有转发列表和规则管理接口。

## 端口互联标记

使用 IX 等第三方转发时，可通过端口互联标记补齐两条已有规则之间缺失的展示段。标记只影响完整路径展示与追踪，不修改规则、节点配置、地球节点或线路，不触发探测、流量统计或计费。

- `POST /api/v1/network/port-link/candidates` 返回 `{"targets":[{"index":0,"raw":"主机:端口","host":"主机","port":端口}],"candidates":[{"entryId":"f<规则ID>-n<节点ID>-p<端口>","forwardId":2,"forwardName":"规则名","nodeId":3,"nodeName":"节点名","ip":"入口IP","addresses":["入口IP"],"port":30001,"protocols":["tcp","udp"],"tcpSupported":true,"remoteAddr":"目标"}]}`。候选只包含当前账号有权操作的规则入口，不含上游规则自身；传入 `upstreamTargetIndex` 时还会排除会导致重复、自连、成环或覆盖当前账号可见自动衔接的入口。其他账号的隐藏标记不改变候选列表和数量；普通用户不能读取他人规则的候选。
- `POST /api/v1/network/port-link/create` 创建标记，返回 `{"id":<标记ID>,"upstreamForwardId":1,"upstreamTargetIndex":0,"downstreamEntryId":"f<规则ID>-n<节点ID>-p<端口>","downstreamForwardId":2,"upstreamTarget":"主机:端口"}`。两端规则都必须存在且当前账号有权操作；上游目标序号、目标地址/端口与下游具体入口必须匹配。可在确认时附带 `upstreamTarget`（当前目标 `主机:端口`）和 `downstreamEntryAddress`（所选入口当前展示的 `地址:端口`）核对打开弹窗后身份未变化；地址变化、目标分支被删除或所选入口端口已不存在时同样提示重新选择且不写入（省略这两个身份字段的旧请求仍返回原有「不存在」错误）。写入使用主控完整真实关系图检查成环和已有自动衔接；普通账号遇到不可见的已有标记、自动衔接或循环冲突时统一返回不分类的「无法标记这两个端口」，不暴露隐藏端点、标记或原因，管理员或当前权限可直接观察到的冲突保留具体提示。每个上游规则的具体目标至多一个去向，允许不同目标指向同一下游入口；拒绝重复、自连、成环、一对多及覆盖已有自动衔接。越权或非法关系不落库。标记不修改规则、节点配置、探测结果、流量和计费，不产生额外探测或流量。
- `POST /api/v1/network/port-link/delete` 删除一个标记，未知标记与无权解除的标记返回相同的「端口互联标记不存在」业务响应；删除后完整路径恢复为独立路径。
- 标记持久保存；刷新、重新登录和主控重启后保留。删除任一相关规则、替换上游目标地址或端口、修改所选下游入口端口时清理受影响的标记，改名或修改备注不影响关系。标记表随主控启动自动创建，旧数据库和现有规则无需重新保存。

## 转发目标「IX 入口」标签

`POST /api/v1/forward/target-label/set` 为某条规则的一个已配置目标标记或取消描述性「IX 入口」标签。请求体为 `{"forwardId":1,"target":"IPv4:端口 或 [IPv6]:端口","ixEntry":true}`；`target` 必须匹配该规则当前 `remoteAddr` 中的一个目标（按 IPv4/IPv6 规范化规则匹配，IPv6 需带方括号），`ixEntry` 为布尔值。成功返回 `{"forwardId":1,"target":"规范化地址:端口","host":"规范化主机","port":端口,"ixEntry":true}`。域名或非法端点会被拒绝。

标签按「规则 + 规范化后的已配置目标主机与端口」绑定，不依赖目标列表下标：重排 `remoteAddr` 后保留；替换或移除目标、删除规则会清除对应标签，之后重新加入相同目标不会继承；同一 IP 的不同端口、同一端点在另一条规则上都分别设置。只有对该规则有操作权限的账号可以标记或解除（管理员可操作全部规则，普通用户只能操作自己的规则）；标签通过 `/api/v1/network/snapshot` 的 `segments[].target.ixEntry` 按快照可见范围返回。

该操作只写标签，不修改规则 `remoteAddr`、端口、策略、`updatedTime` 或节点配置，不下发节点，不触发或改变延迟探测、端口互联、流量统计和计费。刷新、重新登录及主控重启后保留；主控启动时自动创建标签表并清理已失效目标的标签，旧 SQLite 数据库和现有规则无需重新保存，旧接口请求不受影响。

## 单段快速刷新与延迟状态

`POST /api/v1/network/refresh` 只刷新当前快照中的一个已授权链路段，请求体为 `{"forwardId":1,"segmentId":"...","revision":"..."}`。服务端不接受客户端指定探测地址，而是从规则和目标段标识重新解析当前有效目标，并复核规则所属账号、隧道授权、配额、规则和隧道状态、节点在线情况与已校验目标。

- 成功响应的 `data` 为 `{"revision":"...","segmentId":"...","result":{...}}`，其中 `result` 与快照 `results` 中的结构一致。
- `revision` 过期或探测期间配置变化返回业务码 `409`，应重新读取 `/api/v1/network/snapshot`；伪造或越权段统一返回「转发或段不存在」，不派发探测。
- 快速刷新每个目标只做一次 TCP 建连（与自动调度复用结果）；原 `/api/v1/forward/diagnose` 完整诊断仍测四次。重复刷新在途同一目标会合并为一次探测，并按账号限流（滚动 60 秒内最多 30 次探测，超出返回 `429`）；限流、昂贵请求并发预算和探测并发预算在构图前检查，请求取消会传入构图。全局同时最多 16 个手动请求/探测，超出返回 `busy` 状态；普通用户仍沿用其账号的公网地址校验。
- 延迟状态为 `untested`/`ok`/`timeout`/`failed`/`busy`/`expired`/`paused`/`offline`/`unsupported`；`latencyMs` 在无有效数值时为 `null`。失败会立即替换旧值；默认连续两个当前检测周期无新结果过期；暂停、离线、撤权、配额用尽或仅 UDP 段隐藏旧数值并按对应状态返回，恢复后等待新结果；同键段分别按各自资格投影，前端刷新以授权快照结果为准，不把单段状态盲写全部同键段。旧节点只返回汇总错误时归类为 `failed`，不推断为超时。
- 未接入面板的外部目标仍按原权限检测；`paused`/`offline`/`unsupported` 段返回对应状态且不派发探测。
