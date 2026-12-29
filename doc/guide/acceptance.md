# 验收报告

本页记录 FLZX 1.1.1 综合验收（#18，父规格 #12）以及 1.1.0 转发网络可视化与延迟验收（#9）的历史基线。

## 1.1.1 综合验收（#12 / #18）

执行日期：2026-12-28。验收基线为本地集成分支 `feat/forward-network-1.1.1` 提交 `adabad165fe73ddaacf42b53add70f3fa1f4363e`，交付分支为 `test/persistent-upgrade-compat`；旧版对照使用仓库中的实际 `1.1.0` 标签 `240ff80e074740e6ca827da739b12acd7a20a578`。所有升级、重启、计费和浏览器验证都在临时数据库、临时工作目录及隔离命名空间中执行，没有修改生产数据或服务。

### 结论

1.1.1 的综合场景通过，没有发现阻断发布的范围内缺陷；验收期间修复了在线演示把非入口受管服务器误判为外部节点的问题并补充回归。本轮为**有条件通过**：

- 完整 IX 场景 `120(HK) → 160(JP)` 与 `150(SG) → 50(US)` 在桌面和手机浏览器均显示香港、新加坡两面受管服务器旗帜、两条真实线路、两台受管服务器和两个外部节点；外部目标日本、美国不单独显示旗帜或地区筛选项，线路明细标注去向；标记后两条路径合并并可追踪、解除后分开，地球始终只画两条真实线路，不新增互联段或规则卡片。相关用例见 `tests/e2e/test_ix_acceptance.py`，既有 E2E 继续覆盖多对一、权限隔离、密集地区旗帜、分组、表格、排序、搜索、筛选、暂停、自动串联和延迟展示。
- 使用实际 `1.1.0` 标签构建的旧主控创建持久数据，再由当前主控在同一 SQLite 文件上升级、重启：23 项检查全部通过（`tests/acceptance/results/upgrade-from-1.1.0.json`）。升级后无需重新保存规则即识别两个受管服务器地区和两个外部目标地区、两台受管服务器和两个外部节点；原有表数据、浏览器会话、转发流量/计费字段和延迟设置保留；普通账号看不到隐藏配置，也不能越权读取候选或写入/解除标记；标记在重启和改名后保留，解除后规则、探测结果、流量及计费不变。
- 真实路由契约测试证明标记和解除不触发额外探测命令（标记前 2 条 `TcpPing`，标记前后数量一致），并且 `forward/list`、`user/package`、快照段、节点、外部节点和探测结果在标记前后逐字段一致。隔离 Realm + 真实 `paneld` + nftables 计费验收对当前构建、1.1.0 旧 Agent 和 1.0.6 旧 Agent 均通过 11 条流量场景与端口互联前后对照（`port_link.ok: true`、`failures: []`），结果为 `tests/acceptance/results/panel-billing.json`、`panel-billing-old-agent-1.1.0.json`、`panel-billing-old-agent-1.0.6.json`。
- 后端 `go vet ./...` 与 `go test -count=1 ./...`、节点 Agent `go vet ./...` 与 `go test -count=1 ./...` 全部通过。前端 ESLint 0 error（保留 5 条既有测试文件 warning）、生产构建通过、Node 单元测试 `89/89` 通过、离线演示检查输出 `demo ok: 7 admin + 3 user pages`；VitePress 文档构建通过。
- Playwright 正常组 `61/61` 通过，首次强制改密组 `13/13` 通过。

### 评审修复复验（#12 / #15 / #17，基线 `3ae85f5`）

修复分支 `fix/port-link-review-fixes` 复核了端口互联标记的写入一致性、权限泄露和确认陈旧问题：

- 创建标记在主控事务内基于完整真实图（含其他账号隐藏规则、自动衔接和标记）校验，并用既有 `forwardUpdates` 保存标记和 `forwardPortMu` 协调写入、DNS 预取与配置变更；并发互指、隐藏账号回路、隐藏自动衔接、普通用户创建前所有权变化均拒绝且不落库。解除在保存标记持有期间拒绝执行，避免配置下发失败回滚时复活已解除关系；隧道更新也持有受影响规则的保存标记。
- 快照保留自动边，压制会与自动边成环的合法手动标记；纯自动环仍按原语义展示。普通用户候选不再受隐藏标记影响，未知与越权解除统一返回「端口互联标记不存在」，创建遇到隐藏目标冲突返回中性提示。
- 确认标记时携带当前目标 `upstreamTarget` 与入口 `downstreamEntryAddress` 身份；目标同下标替换、目标分支被删除、入口地址变化或所选入口端口已不存在时均返回重新选择提示，弹窗刷新可选项后需重新确认；旧请求省略身份字段时保留原有「不存在」错误。API 参考、用户指南、在线演示与浏览器/契约测试已同步。
- 补充复核：普通账号遇到不可见的已有标记、自动衔接或循环冲突时统一返回不分类的「无法标记这两个端口」，管理员或当前权限可直接观察到的标记/自动衔接/循环冲突保留具体原因；判断仅复用已加载的完整快照，不额外加载全图。契约测试逐一覆盖三类隐藏冲突，浏览器与契约测试覆盖删除目标和入口端口变化后的重新选择。

实测（2026-12-28，基线 `3ae85f5`）：后端 `gofmt -l .` 为空、`go vet ./...` 通过、`go test -count=1 ./...` 全量通过（含新增端口互联契约、并发、回滚窗口、所有权重校验、隐藏冲突中性与快照环压制测试）；前端 `pnpm run build`、ESLint 检查通过；Node 单元测试 `87/87`；离线演示输出 `demo ok: 7 admin + 3 user pages`。使用仓库 `/tmp/e2e-venv` 实跑正常组 58 项全部通过（含新增陈旧目标/入口重新选择浏览器用例和完整 IX 桌面/手机场景）。本轮未重新执行隔离 Realm 计费与真实 1.1.0 标签升级脚本，沿用既有基线结果；标记与解除不修改规则、探测、流量和计费的行为由真实路由契约测试复跑覆盖。

### 完整 IX 场景与浏览器回归

新增 `tests/e2e/test_ix_acceptance.py` 覆盖：

- 管理员桌面：地球显示 `2 台服务器 · 2 个地区`、`2 个外部节点`、香港和新加坡两面受管服务器旗帜、`HK>JP 31 ms` 与 `SG>US 57 ms`，且不存在 `JP>SG` / `JP>US`；完整路径初始为两条「入口 → 落地」。弹窗说明文案、自动带入 `198.51.100.12:20001`、按入口 IP 搜索、取消不保存、确认后合并为两张卡片的「入口 → 落地」且保留原两段延迟；互联图标详情显示方向、地址和「此段转发由外部服务提供，已手动标记。」；分组搜索、表格视图继续可用；解除时取消保留、确认后恢复两条路径，地球在标记前后始终只有两条真实线路。
- 手机（390×844，触摸）：两面受管服务器地区旗帜均可见且触控区域不小于 44px，线路延迟可读；标记后路径纵排、无横向溢出，地球仍保持两台服务器/两个地区和两条线路。
- 其它 Spec 行为由现有 E2E 回归覆盖并在本轮完整重跑：多对一和共享下游追踪（`test_forward_network.py`）、权限隔离（`test_user_permissions.py`、`test_network_external_details.py`）、密集地区旗帜与背面隐藏/旋转/复位（`test_globe_flags.py`、`test_network_globe.py`）、分组/表格/排序/搜索/筛选/暂停/自动串联/延迟状态（`test_forward_network.py`、`test_network_globe.py`、`test_network_review_regression.py`）。
- 本轮修复：演示站管理员地球曾把 3 台仅作为规则目标、未作为隧道入口的受管服务器误算成外部节点（显示 5 个外部节点）；现按管理员可见全部受管服务器、普通用户只含入口节点的范围构图，演示检查锁定 `6 台服务器 · 5 个地区 · 2 个外部节点` 并覆盖标记/解除流程（`vite-frontend/scripts/demo/check.mjs`）。

### 从实际 1.1.0 标签的持久升级、重启与权限

复跑命令：`tests/acceptance/run_upgrade_1.1.0.sh tests/acceptance/results/upgrade-from-1.1.0.json`。脚本用 `git archive 1.1.0` 构建旧主控，经旧主控真实 API 创建两台节点（自动 HK 与手动 SG 归属地）、两条隧道、普通用户及两条规则，并写入持久会话、流量计费字段、统计行和延迟设置，再停止旧主控并由当前主控在同一 SQLite 文件上启动和重复重启。默认使用仓库自带四地区样例 MMDB，保证结果可重复。

证据文件 `tests/acceptance/results/upgrade-from-1.1.0.json` 中 23 项检查全部为 `true`，关键事实：

- 升级前后 `schema_version` 均为 `12`；启动自动创建 `forward_port_link` 表；升级前已有的 `node`、`tunnel`、`chain_tunnel`、`user`、`user_tunnel`、`forward`、`forward_port`、`vite_config`、`statistics_flow` 行逐字段完全一致。
- 1.1.0 快照中 `externalNodes` 为空；升级后未编辑规则即出现两个外部节点 `198.51.100.12`（JP/日本/端口 20001）和 `198.51.100.33`（US/美国/端口 40001），地区集合为 `HK`,`JP`,`SG`,`US`，`nodes` 仍为两台受管服务器，段仍为两条 `terminal`，没有推断 `160 → 150` 中间线路。
- 升级前保存的普通用户浏览器会话升级后仍有效；升级前后规则 `inFlow/rawInFlow` 与用户套餐 `inFlow/outFlow: 777/888`、延迟设置 `latency_auto_enabled=false`、`latency_check_interval_seconds=240` 均保持。
- 另一无授权普通用户快照为可见范围且不含任何隐藏节点、段或外部节点；读取候选、跨规则创建和删除标记均被主控拒绝。规则所有者可看到候选并创建标记，普通用户不能越权解除。
- 标记在保存后、主控重启后和规则改名后保留；解除后路径分开，`forward`、`forward_port`、`statistics_flow`、用户套餐及快照探测结果与标记前完全一致。

### 标记前后规则、探测、流量与计费对照

- 契约测试 `go test ./tests/contract -run TestNetworkPortLinkAcceptanceNoRuleProbeTrafficOrBillingChanges -v -count=1` 使用真实路由、SQLite、样例归属地库和会记录命令的模拟节点 WebSocket：先对两条规则执行单段刷新（产生 2 条 `TcpPing`），标记创建后等待检查没有新增探测命令；快照 `results`、`segments`、`nodes`、`externalNodes`、`forward/list`、`user/package` 的 JSON 序列在标记前后和解绑后均完全相同。
- 隔离 Realm 计费脚本在原有 11 条流量场景后，对真实 nftables 计数、落地连接统计、规则列表、用户套餐和快照结果进行标记前后对照，并再次在解除后对照；当前构建、1.1.0 旧 Agent、1.0.6 旧 Agent 三份结果的 `port_link.ok`、`rules_probes_traffic_billing_unchanged` 和 `unmark_unchanged` 均为 `true`。

| 验收对象 | 手动刷新 p50 / p95 | 普通/零/单向倍率2/双向原始 in/out | 配额场景原始 in/out | 端口互联对照 |
| --- | --- | --- | --- | --- |
| 当前构建 | 4.04 / 5.62 ms | 1320/1216；1320/1216；1320/1216；1320/1216 | 616540 / 616436 | 通过 |
| 1.1.0 Agent（标签 `1.1.0`） | 3.53 / 4.39 ms | 同上 | 616020 / 616332 | 通过 |
| 1.0.6 Agent（`1201cc7`） | 3.31 / 5.05 ms | 同上 | 616384 / 616332 | 通过 |

当前构建的计费倍率结果保持：普通计费 1320/1216、零倍率计费 0/0 且保留原始流量、单向倍率 2 为 2640/2432、双向为 2640/2432；共享上游 1/2 为 820/716 与 1020/916、共享下游 1840/1632；PROXY v1 为 2268/270；关闭下游上游 316/216、下游 264/164；Alice 套餐 11024/8198、Bob 616540/616436 且 `overQuota: true`，配额规则暂停后 nft 计数清零。手动刷新仍为前 30 次成功、第 31 次 429。三份结果均 `ok: true`、`failures: []`。

### 旧 Agent 兼容性与文档演示

- 1.1.0 与 1.0.6 的节点助手均从实际源码基线导出，只编译旧版节点助手并连接当前主控，在隔离 netns/Realm 2.9.6/nftables 下完成全部上报、计费、配额、延迟和端口互联场景，无需升级 Agent。
- 更新了 `doc/index.md`、`doc/guide/forward.md`、`doc/guide/servers.md`、`doc/guide/upgrade.md`、`doc/guide/preview.md`、`doc/changelog.md`（1.1.1 外部节点、旗帜与端口互联说明）、`skills/flzx-api/` 参考（快照 `externalNodes`、目标字段、权限边界、端口互联响应与无副作用说明）以及 `tests/acceptance/README.md` 复跑命令。
- 在线演示同步加入旗帜、外部节点明细和端口互联标记/解除流程检查；`doc && npm run build` 通过。

### 未覆盖项与风险（1.1.1）

- 浏览器 E2E 的完整 IX 与界面回归使用模拟 API；真实主控的鉴权、持久升级、重启、权限裁剪由升级脚本、契约测试和隔离计费脚本覆盖，二者互补但不等同于多台真实公网服务器集群。
- 升级脚本快照中的四个可定位地区（两个受管服务器地区与两个外部目标地区）使用仓库样例 MMDB 做确定性映射；实际部署的地区显示依赖随镜像打包的 DB-IP Country Lite 数据。验收未访问外网查询 IP，也未修改生产数据库。
- 旧 Agent 兼容性通过复用真实上报与 `kernel.Manager` 的 Go overlay 节点助手在隔离 netns 中验证，不是完整 systemd/Docker 生产安装；升级脚本中为让旧主控允许创建规则将节点状态置为在线（无实时节点连接），节点实时行为由隔离计费与旧 Agent 用例单独验证。
- 密集旗帜、触控、主题与旋转在 headless Chromium 桌面/手机视口验证，未覆盖真实低端手机、不同浏览器内核和长时间运行；`doc/guide/preview.md` 沿用现有截图，未重新拍摄 1.1.1 新界面。
- 1.1.0 既有边界继续存在：完整路径/分组/表格/地球明细单次最多渲染 200 条，超大规则集快照/建模开销仍随规则数增长，跨月重置仅由可控时钟单元测试覆盖；本轮未重新执行 100/1,000/10,000 段负载测量，沿用下方 1.1.0 基线数据。

---

## 1.1.0 验收基线（历史）

本报告记录 FLZX 转发网络可视化、完整路径与分段延迟（#1）以及性能、计费、兼容性验收与文档交付（#9）的验收结果。验收基线为 `feat/forward-network` 提交 `d81cca0`（合并 `ac1993b`），旧版 Agent 兼容基线为 1.0.6 源码 `1201cc7`。执行日期：2026-12-28。

### 结论

本轮验收的主要场景通过，但存在明确未覆盖项和容量限制，属于**有条件通过**：

- 当前面板与 1.0.6 Agent 在隔离 Realm、真实面板上报和 nftables 计费下均通过 11 条场景；手动刷新 p95 分别为 `4.12 ms` 和 `6.04 ms`，均表现为前 30 次成功、第 31 次返回 `429`。
- 8 项数据库建库、升级、重复启动与备份恢复测试通过；后端全量 `go test ./...` 与 `go vet ./...` 通过。跨月流量重置只在可控时钟单元测试中验证，未等待真实自然月切换。
- 前端生产构建和离线演示检查通过（7 个管理员页面 + 3 个普通用户页面）；Node 单元测试 `71/71` 通过；Playwright 正常组 37 项和首次改密组 13 项均取得通过结果，其中正常组首轮在宿主并发下有 2 项超时，隔离复跑 2/2 通过，大快照筛选用例另行复跑 1/1 通过。
- 共享 1 vCPU / 1.9 GiB headless 环境下，100 / 1,000 / 10,000 段热快照集中 p95 为 `4.3 / 24.3 / 333.4 ms`，分散 p95 为 `5.0 / 20.8 / 232.1 ms`；分散探测覆盖率分别为 `100% / 99.5% / 89.43%`。1,000 段热快照 p95 低于 300 ms 的初始目标达到；10,000 段集中场景超过 300 ms。
- 有界渲染把完整路径、分组、表格和地球明细单次限制在 200 条入口或成员。搜索与筛选仍按完整数据匹配，但快照生成、建模、筛选和排序仍随规则数增长；**不能把有界渲染理解为所有场景、所有设备和所有操作在超大规则集下都能无条件即时访问**。真低端设备未覆盖。
- DB-IP 署名、用户指南、接口参考和待发布更新日志已更新；VitePress 文档构建通过。

### 环境与范围

- 验收环境为共享的 x86_64 Linux 主机：1 vCPU、1.9 GiB 内存，headless Chromium；未使用真实低端手机或低端桌面设备。
- 真实链路计费验收通过 Linux user+network namespace 隔离，使用真实 `paneld`、经 SHA-256 校验的 Realm 2.9.6、复用 Agent 真实上报与 `kernel.Manager` 的节点助手，以及独立 netns 和 nftables 表；不是多台物理公网节点组成的生产集群。
- 完整路径、地球和分段延迟的浏览器场景主要使用模拟 API 响应验证界面行为；真实面板、鉴权、上报、计费、DNS/地区和延迟状态另由后端契约测试及隔离 Realm 验收覆盖。
- 负载测量使用 100 / 1,000 / 10,000 段合成快照，分别覆盖集中和分散分布；浏览器指标来自 headless Chromium，不代表真实低端设备或真实生产数据分布。
- 完整复跑命令见仓库 `tests/acceptance/README.md`；原始结果文件位于 `tests/acceptance/results/`。

### 后端：真实 Realm、面板结算与兼容性

`tests/acceptance/results/panel-billing.json`（当前构建）与 `panel-billing-old-agent-1.0.6.json`（1.0.6 Agent 源码 `1201cc7`）均满足 `ok: true`、`failures: []`。当前构建的 11 条场景结果如下：

| 场景 | 原始流量 in/out（字节） | 计费流量 in/out（字节） | 说明 |
| --- | ---: | ---: | --- |
| 普通倍率 | 1320 / 1216 | 1320 / 1216 | 倍率 1、单向 |
| 零倍率 | 1320 / 1216 | 0 / 0 | 保留原始统计，不扣套餐 |
| 单向倍率 2 | 1320 / 1216 | 2640 / 2432 | 原始字节按倍率 2 计算 |
| 双向 | 1320 / 1216 | 2640 / 2432 | 双向模式 |
| 共享上游 1 | 820 / 716 | 820 / 716 | 汇入同一下游 |
| 共享上游 2 | 1020 / 916 | 1020 / 916 | 汇入同一下游 |
| 共享下游 | 1840 / 1632 | 1840 / 1632 | 落地收到 2 次连接、1200 字节 |
| PROXY v1 | 2268 / 270 | 2268 / 270 | 落地收到 `PROXY TCP4 ...` 头，共 2039 字节 |
| 关闭下游的上游 | 316 / 216 | 316 / 216 | 上游仍可测通 |
| 关闭下游 | 264 / 164 | 264 / 164 | 下游失败 |
| 配额耗尽 | 615916 / 616124 | 615916 / 616124 | 规则自动暂停，nft 计数清零 |

补充结果：

- 用户套餐核对：Alice 计费流量 `11024 / 8198`、未超额；Bob `615916 / 616124`、`overQuota: true`，与规则计费合计一致。
- 下游关闭时：上游延迟状态 `ok`（`0.072862 ms`），下游 `failed`、`latencyMs: null`，消息为「所有TCP连接尝试都失败」；快照中的上下游状态与单段刷新一致。
- 配额耗尽后：规则状态 `0`（暂停），快照和刷新均返回 `paused`，nft 暂停前计数为 `615916 / 616124`，暂停后为 `0 / 0`。
- 手动刷新限流：连续 31 次请求中前 30 次 `code=0`，第 31 次 `code=429`；当前构建手动刷新 p50 `3.3 ms`、p95 `4.12 ms`，1.0.6 Agent p50 `4.17 ms`、p95 `6.04 ms`。
- 1.0.6 Agent（源码 `1201cc7`）同样通过 11 条场景、前 30 次成功第 31 次 `429`；其配额场景原始/计费计数为 `616332 / 616436`，关闭下游场景为 `264 / 152`，属于该次流量样本差异，均与预期一致。

复跑命令见 `tests/acceptance/README.md` 第 1 节（当前 Agent 与 1.0.6 Agent 兼容复跑）。

### 数据库升级、重启与备份恢复

以下 8 项测试通过：

1. `TestFreshSchemaRefusesUnversionedNodeWithoutChangingIt`：空库遇到未版本化旧节点表时拒绝修改。
2. `TestOpenPreservesUnsupportedForwardDatabase`：不兼容旧转发库保持原样并拒绝打开。
3. `TestOpenCreatesOnlyCoreSQLiteTables`：空库只创建当前核心表。
4. `TestOpenRestartsCurrentSchemaAndRejectsDifferentVersion`：重复启动复用当前结构，拒绝不兼容版本。
5. `TestUpgradeV12NodeProtocolBlock`：旧库补充协议屏蔽字段，重复启动保留业务值。
6. `TestUpgradeV11WithBusinessRowsAndRevokedSessions`：v11 业务数据、计费数据和撤销会话在升级及重启后保持正确。
7. `TestUpgradeV12NodeCountryOverride`：手动归属地字段升级、重复打开和值保留。
8. `TestBackupRestorePreservesForwardNetworkData`：备份恢复保留节点手动地区、协议屏蔽、转发计费数据和延迟检测设置。

后端全量 `go test -count=1 ./...` 通过，`go vet ./...` 无输出。复跑命令见 `tests/acceptance/README.md` 第 2 节。

**限制**：跨月流量重置与恢复仅由可控时钟单元测试覆盖，没有等待真实自然月切换，也没有在真实跨月时刻做端到端验证。

### 负载、渲染与兼容性

#### 后端热快照与探测覆盖

共享 1 vCPU / 1.9 GiB 环境、每组预热后测量 10 次：

| 段数 | 集中热快照 p95 | 分散热快照 p95 | 集中探测覆盖 | 分散探测覆盖 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 4.3 ms | 5.0 ms | 100% | 100% |
| 1,000 | 24.3 ms | 20.8 ms | 100% | 99.5% |
| 10,000 | 333.4 ms | 232.1 ms | 100% | 89.43% |

说明：探测覆盖使用一个 180 秒周期和模拟时钟测量，集中/分散分别统计。1,000 段初始目标为热快照 p95 低于 300 ms，已达到；10,000 段集中热快照 p95 为 `333.4 ms`，说明万段场景下快照生成仍可能超过 300 ms，本版未承诺万段也满足同一阈值。10,000 段分散覆盖为 `89.43%`，且 10,000 段快照响应约 8.1 MB，不能视为所有部署都能实时处理。

#### 浏览器渲染与有界降级

生产构建结果（`tests/acceptance/results/frontend-load-production.json`）如下：

| 段数 / 模式 | 渲染 s | DOM 节点 | 规则卡片/行 | JS 堆 | 表格切换 ms | 搜索填充 ms | 地球拖动 p95 | 列表拖动 p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 集中 | 2.584 | 3892 | 100 | 11.9 MB | 439.3 | 173.8 | 26.1 | 28.2 |
| 100 分散 | 1.423 | 3892 | 100 | 11.9 MB | 400.5 | 162.4 | 24.3 | 25.8 |
| 1,000 集中 | 2.667 | 7401 | 200 | 18.2 MB | 813.7 | 191.4 | 24.1 | 42.5 |
| 1,000 分散 | 1.788 | 7393 | 200 | 18.2 MB | 848.3 | 191.3 | 23.7 | 35.3 |
| 10,000 集中 | 5.251 | 7401 | 200 | 42.1 MB | 435.8 | 163.9 | 40.0 | 20.5 |
| 10,000 分散 | 2.154 | 7401 | 200 | 39.6 MB | 352.8 | 213.0 | 17.4 | 20.6 |

开发服务器结果（`tests/acceptance/results/frontend-load.json`）同样保留在仓库中：1,000 段地球拖动 p95 为 `31.3 / 29.1 ms`，10,000 段分散地球拖动 p95 曾达到 `60.1 ms`；此前开发环境另一次记录过 1,000 段地球拖动 p95 `35.4 ms`。这些是开发环境历史测量，波动明显，不能替代生产构建或低端设备结论。

有界渲染与筛选限制：

- 完整路径、分组、表格和地球线路明细单次最多渲染 200 条入口或成员，超出时显示总数和上限提示。验证了 10,000 段时规则卡片/表格行/分组行均限制为 200 条，地球线路明细限制为 200 条。
- 搜索和筛选按完整规则/快照数据匹配；10,000 段测试中，表格和分组视图可通过搜索 `Rule 9999` 以及端口筛选定位到第 9,999 条规则并打开详情。完整路径视图一次仍最多渲染 200 条入口，筛选后超过上限时继续提示。
- 该限制只约束 DOM 渲染数量，不会减少服务端快照生成、浏览器内的快照建模、地球聚合、筛选、排序和分组计算；10,000 段下这些处理仍可能造成秒级等待和数十 MB 堆占用。未渲染的规则需要先搜索或筛选缩小范围后操作，拖动排序也只作用于当前显示的规则。
- 真低端设备、真实手机和长时间运行下的内存变化未覆盖；因此不能将 10,000 段下的有限场景通过表述为所有场景可无条件访问。

### 前端测试与演示

- 生产构建：`pnpm run build` 通过。
- 离线演示：`VITE_DEMO=true VITE_BASE=/flzx/demo/ pnpm exec vite build --outDir dist-demo` 后运行 `node scripts/demo/check.mjs dist-demo`，输出 `demo ok: 7 admin + 3 user pages`。
- Node 单元测试：`71/71` 通过。
- Playwright 正常组 37 项：首轮在宿主并发下 35 项通过、2 项超时（`test_navigate_to_forward_page` 和 `test_large_snapshot_renders_bounded_and_remains_operable`）；隔离复跑这 2 项 `2/2` 通过，大快照筛选用例另行隔离复跑 `1/1` 通过。记录时应保留“首轮 2 次超时、隔离复跑通过”的事实，不能表述为单次无并发全量通过。
- Playwright 首次改密组 13 项：`13/13` 通过。

### 文档、署名与发布说明

- 用户指南 `doc/guide/forward.md`、`doc/guide/servers.md` 补充完整路径、地球、分段延迟、手动归属地、渲染上限和筛选限制说明。
- API skill 参考 `skills/flzx-api/` 补充网络快照/单段刷新、延迟设置、地区字段、限流和渲染限制说明，并保留原始 JWT 已停用、网页会话和多用户权限边界。
- DB-IP 署名已更新到 `NOTICE`、`go-backend/geo/NOTICE.md`、用户指南和 API 参考：使用随镜像打包的 DB-IP Country Lite 2026-12（IP Geolocation by DB-IP，CC BY 4.0），运行时只读本地 MMDB，不向外部服务提交待查 IP；归属地仅表示国家或地区，不代表机房精确位置，本地库缺失或损坏时返回未知地区且不影响服务器和转发管理。
- `doc/changelog.md` 增加 `## 未发布` 章节，说明功能、升级建议、真实流量计费提示和界面限制。
- `(cd doc && npm ci && npm run build)` 通过；文档内未包含机器专属绝对路径。

### 复跑入口

完整命令与依赖说明见 `tests/acceptance/README.md`，主要入口为：

```bash
# 真实 Realm/面板结算（当前 Agent）
REALM=/path/to/realm GEO_DB=/path/to/country.mmdb \
  tests/acceptance/run_panel_billing.sh tests/acceptance/results/panel-billing.json

# 数据库 8 项升级恢复测试与后端全量/vet
(cd go-backend && go test ./internal/store/repo -run 'Test(FreshSchemaRefusesUnversionedNodeWithoutChangingIt|OpenPreservesUnsupportedForwardDatabase|OpenCreatesOnlyCoreSQLiteTables|OpenRestartsCurrentSchemaAndRejectsDifferentVersion|UpgradeV12NodeProtocolBlock|UpgradeV11WithBusinessRowsAndRevokedSessions|UpgradeV12NodeCountryOverride|BackupRestorePreservesForwardNetworkData)' -v -count=1)
(cd go-backend && go vet ./... && go test -count=1 ./...)

# 负载与前端构建/测试
(cd go-backend && FLZX_RUN_LOAD=1 go test ./tests/load -run TestNetworkSnapshotLoad -v -count=1)
(cd go-backend && FLZX_RUN_LOAD=1 go test ./internal/http/handler -run TestLatencySchedulerCoverageLoad -v -count=1)
(cd vite-frontend && pnpm run build)
(cd vite-frontend && VITE_DEMO=true VITE_BASE=/flzx/demo/ pnpm exec vite build --outDir dist-demo && node scripts/demo/check.mjs dist-demo)
(cd doc && npm ci && npm run build)
```

### 未覆盖项与残留风险

- **真低端设备未覆盖**：仅有共享 1 vCPU / 1.9 GiB 的 headless Chromium 结果；低端桌面、真实手机、不同浏览器和长时间运行的内存/掉帧未验证。
- **超大规则集不是无条件可用**：200 条仅限制渲染数量，快照生成、建模、筛选、排序和分组仍随规则数增长；10,000 段集中热快照 p95 `333.4 ms`、渲染最高约 `5.251 s`、堆占用最高约 `42.1 MB`，分散探测覆盖 `89.43%`，未渲染规则需先缩小范围。
- **时间相关验证有限**：跨月流量重置和恢复仅由可控时钟单元测试覆盖，未做真实自然月切换。
- **环境模拟边界**：隔离 Realm 计费使用本地 netns 和节点助手，不是多台物理公网节点；大多数前端界面场景使用模拟 API，真实面板集成由后端契约和隔离计费验收补充。
- **兼容范围**：旧 Agent 仅验证了 1.0.6 源码 `1201cc7`；更早版本未验证，旧节点仅返回汇总错误时归类为检测失败，不推断具体原因。
- **归属地精度**：DB-IP Country Lite 为国家/地区级数据，不能代表机房精确位置；根据 #1 补充说明，此前 8,841 个 AWS 样本的地区一致率为 `81.33%`，仅代表该样本，异常定位需要管理员手动纠正或恢复自动识别。
- **测试执行方式**：Playwright 正常组首轮在宿主并发下有 2 项超时，依靠隔离复跑确认通过；不是一次无并发全量运行的 37/37 结果。
