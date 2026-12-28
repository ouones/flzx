# 验收报告

本报告记录 FLZX 转发网络可视化、完整路径与分段延迟（#1）以及性能、计费、兼容性验收与文档交付（#9）的验收结果。验收基线为 `feat/forward-network` 提交 `d81cca0`（合并 `ac1993b`），旧版 Agent 兼容基线为 1.0.6 源码 `1201cc7`。执行日期：2026-12-28。

## 结论

本轮验收的主要场景通过，但存在明确未覆盖项和容量限制，属于**有条件通过**：

- 当前面板与 1.0.6 Agent 在隔离 Realm、真实面板上报和 nftables 计费下均通过 11 条场景；手动刷新 p95 分别为 `4.12 ms` 和 `6.04 ms`，均表现为前 30 次成功、第 31 次返回 `429`。
- 8 项数据库建库、升级、重复启动与备份恢复测试通过；后端全量 `go test ./...` 与 `go vet ./...` 通过。跨月流量重置只在可控时钟单元测试中验证，未等待真实自然月切换。
- 前端生产构建和离线演示检查通过（7 个管理员页面 + 3 个普通用户页面）；Node 单元测试 `71/71` 通过；Playwright 正常组 37 项和首次改密组 13 项均取得通过结果，其中正常组首轮在宿主并发下有 2 项超时，隔离复跑 2/2 通过，大快照筛选用例另行复跑 1/1 通过。
- 共享 1 vCPU / 1.9 GiB headless 环境下，100 / 1,000 / 10,000 段热快照集中 p95 为 `4.3 / 24.3 / 333.4 ms`，分散 p95 为 `5.0 / 20.8 / 232.1 ms`；分散探测覆盖率分别为 `100% / 99.5% / 89.43%`。1,000 段热快照 p95 低于 300 ms 的初始目标达到；10,000 段集中场景超过 300 ms。
- 有界渲染把完整路径、分组、表格和地球明细单次限制在 200 条入口或成员。搜索与筛选仍按完整数据匹配，但快照生成、建模、筛选和排序仍随规则数增长；**不能把有界渲染理解为所有场景、所有设备和所有操作在超大规则集下都能无条件即时访问**。真低端设备未覆盖。
- DB-IP 署名、用户指南、接口参考和待发布更新日志已更新；VitePress 文档构建通过。

## 环境与范围

- 验收环境为共享的 x86_64 Linux 主机：1 vCPU、1.9 GiB 内存，headless Chromium；未使用真实低端手机或低端桌面设备。
- 真实链路计费验收通过 Linux user+network namespace 隔离，使用真实 `paneld`、经 SHA-256 校验的 Realm 2.9.6、复用 Agent 真实上报与 `kernel.Manager` 的节点助手，以及独立 netns 和 nftables 表；不是多台物理公网节点组成的生产集群。
- 完整路径、地球和分段延迟的浏览器场景主要使用模拟 API 响应验证界面行为；真实面板、鉴权、上报、计费、DNS/地区和延迟状态另由后端契约测试及隔离 Realm 验收覆盖。
- 负载测量使用 100 / 1,000 / 10,000 段合成快照，分别覆盖集中和分散分布；浏览器指标来自 headless Chromium，不代表真实低端设备或真实生产数据分布。
- 完整复跑命令见仓库 `tests/acceptance/README.md`；原始结果文件位于 `tests/acceptance/results/`。

## 后端：真实 Realm、面板结算与兼容性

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

## 数据库升级、重启与备份恢复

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

## 负载、渲染与兼容性

### 后端热快照与探测覆盖

共享 1 vCPU / 1.9 GiB 环境、每组预热后测量 10 次：

| 段数 | 集中热快照 p95 | 分散热快照 p95 | 集中探测覆盖 | 分散探测覆盖 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 4.3 ms | 5.0 ms | 100% | 100% |
| 1,000 | 24.3 ms | 20.8 ms | 100% | 99.5% |
| 10,000 | 333.4 ms | 232.1 ms | 100% | 89.43% |

说明：探测覆盖使用一个 180 秒周期和模拟时钟测量，集中/分散分别统计。1,000 段初始目标为热快照 p95 低于 300 ms，已达到；10,000 段集中热快照 p95 为 `333.4 ms`，说明万段场景下快照生成仍可能超过 300 ms，本版未承诺万段也满足同一阈值。10,000 段分散覆盖为 `89.43%`，且 10,000 段快照响应约 8.1 MB，不能视为所有部署都能实时处理。

### 浏览器渲染与有界降级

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

## 文档、署名与发布说明

- 用户指南 `doc/guide/forward.md`、`doc/guide/servers.md` 补充完整路径、地球、分段延迟、手动归属地、渲染上限和筛选限制说明。
- API skill 参考 `skills/flzx-api/` 补充网络快照/单段刷新、延迟设置、地区字段、限流和渲染限制说明，并保留原始 JWT 已停用、网页会话和多用户权限边界。
- DB-IP 署名已更新到 `NOTICE`、`go-backend/geo/NOTICE.md`、用户指南和 API 参考：使用随镜像打包的 DB-IP Country Lite 2026-12（IP Geolocation by DB-IP，CC BY 4.0），运行时只读本地 MMDB，不向外部服务提交待查 IP；归属地仅表示国家或地区，不代表机房精确位置，本地库缺失或损坏时返回未知地区且不影响服务器和转发管理。
- `doc/changelog.md` 增加 `## 未发布` 章节，说明功能、升级建议、真实流量计费提示和界面限制。
- `(cd doc && npm ci && npm run build)` 通过；文档内未包含机器专属绝对路径。

## 复跑入口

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

## 未覆盖项与残留风险

- **真低端设备未覆盖**：仅有共享 1 vCPU / 1.9 GiB 的 headless Chromium 结果；低端桌面、真实手机、不同浏览器和长时间运行的内存/掉帧未验证。
- **超大规则集不是无条件可用**：200 条仅限制渲染数量，快照生成、建模、筛选、排序和分组仍随规则数增长；10,000 段集中热快照 p95 `333.4 ms`、渲染最高约 `5.251 s`、堆占用最高约 `42.1 MB`，分散探测覆盖 `89.43%`，未渲染规则需先缩小范围。
- **时间相关验证有限**：跨月流量重置和恢复仅由可控时钟单元测试覆盖，未做真实自然月切换。
- **环境模拟边界**：隔离 Realm 计费使用本地 netns 和节点助手，不是多台物理公网节点；大多数前端界面场景使用模拟 API，真实面板集成由后端契约和隔离计费验收补充。
- **兼容范围**：旧 Agent 仅验证了 1.0.6 源码 `1201cc7`；更早版本未验证，旧节点仅返回汇总错误时归类为检测失败，不推断具体原因。
- **归属地精度**：DB-IP Country Lite 为国家/地区级数据，不能代表机房精确位置；根据 #1 补充说明，此前 8,841 个 AWS 样本的地区一致率为 `81.33%`，仅代表该样本，异常定位需要管理员手动纠正或恢复自动识别。
- **测试执行方式**：Playwright 正常组首轮在宿主并发下有 2 项超时，依靠隔离复跑确认通过；不是一次无并发全量运行的 37/37 结果。
