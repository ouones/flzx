# 转发网络验收复跑

本目录保存验收脚本与结果文件；正式结论、环境、指标和限制见 [`doc/guide/acceptance.md`](../../doc/guide/acceptance.md)。依赖只写入临时目录，不改项目模块。除特别说明外，在仓库根目录执行。

> 最新个人自用版候选（产品代码 `fe73d6b`，文档提交后续）见 [`doc/guide/acceptance.md`](../../doc/guide/acceptance.md#个人自用版综合验收-24--31)：后端全量/契约、`go-agent` 基线、前端 `tsc`/`eslint`、CI 同范围 Node 单测 195/195、生产构建、演示构建和文档构建已通过；本地浏览器、演示 `check.mjs`、Playwright E2E、隔离 Realm 真实转发和手机真机**未执行/未验证**。`86a0f23` 的远程补验与 130/130 单测为 PR #32 历史记录，不作为本版通过依据。下面命令是复跑入口，不代表本次已执行或全部通过。

> **个人自用版注意**：`panel_billing.py` 及 `run_upgrade_1.1.0.sh` 仍保留 1.1.1 前的普通用户、套餐计费/倍率/配额、`rawInFlow` 和结构 12 升级场景，尚未按单管理员、纯 IP 与真实流量口径改写；在具备 Realm 2.9.6 与 netns 权限的环境复跑前请先更新脚本和断言。当前环境缺少经校验的 realm 二进制，未运行本目录的隔离脚本；`tests/acceptance/results/*.json` 均为历史基线。

## 1. 隔离 Realm 与面板实际上报结算

需要 Linux user+network namespace、`unshare`、`ip`、`nftables`、Go、Python 3，以及经 SHA-256 校验的 Realm 2.9.6：

- 压缩包 `realm-x86_64-unknown-linux-musl.tar.gz`：`b1cc335547bea8bb2a88178bef12ec7f2363e36200e7ea1d4e1e67627929bf65`
- 解压后 `realm`：`6a1733bfc51e3d19743757ca08f4c81f36afe7972eab0607bef264fc99064208`

### 1.1 当前 Agent

```bash
REALM=/path/to/realm \
GEO_DB=/path/to/country.mmdb \
tests/acceptance/run_panel_billing.sh tests/acceptance/results/panel-billing.json
```

脚本构建当前 `paneld` 和 Go overlay 节点助手（复用 Agent 的真实上报与 `kernel.Manager`），为两个节点各建独立 netns 和 nftables 表，经 Linux bridge 连接面板。覆盖普通倍率、零倍率、单向、双向、两个上游汇入同一共享下游、PROXY v1、落地下游关闭（上游成功 + 下游失败）、配额耗尽暂停和手动刷新限流，并在真实流量与 nftables 计数上比较创建/解除端口互联标记前后的规则、探测结果、流量、计费与落地连接数。结果文件应满足 `ok: true`、`failures: []`、`port_link.ok: true`，且 `rate_limit_codes` 前 30 项为 0、第 31 项为 429。

### 1.2 1.1.0 Agent 兼容复跑（源码标签 `1.1.0`）

以下命令在临时目录导出 1.1.0 源码，只编译**当前面板**和旧版节点助手，不改变当前工作树：

```bash
OLD_AGENT_ROOT=$(mktemp -d)
OLD_AGENT_DIR="$OLD_AGENT_ROOT/agent-1.1.0"
mkdir -p "$OLD_AGENT_DIR"
git archive 1.1.0 | tar -x -C "$OLD_AGENT_DIR"
printf '{"Replace":{"%s/go-agent/internal/agent/acceptance_node_test.go":"%s/tests/acceptance/node_helper_test.go"}}\n' \
  "$OLD_AGENT_DIR" "$PWD" > "$OLD_AGENT_ROOT/overlay.json"
(cd "$OLD_AGENT_DIR/go-agent" && go test -c -overlay="$OLD_AGENT_ROOT/overlay.json" ./internal/agent -o "$OLD_AGENT_ROOT/node.test")
(cd go-backend && go build -o "$OLD_AGENT_ROOT/paneld" ./cmd/paneld)
unshare --user --net --map-root-user --fork env FLZX_ACCEPTANCE_NS=1 \
  python3 tests/acceptance/panel_billing.py \
  --paneld "$OLD_AGENT_ROOT/paneld" --node-bin "$OLD_AGENT_ROOT/node.test" \
  --realm "$REALM" --geo-db "${GEO_DB:-}" \
  --output tests/acceptance/results/panel-billing-old-agent-1.1.0.json
rm -rf "$OLD_AGENT_ROOT"
```

### 1.3 1.0.6 Agent 兼容复跑（源码 `1201cc7`）

沿用同一流程，将源码基线改为 `1201cc7`，结果写入 `panel-billing-old-agent-1.0.6.json`：

```bash
OLD_AGENT_ROOT=$(mktemp -d)
OLD_AGENT_DIR="$OLD_AGENT_ROOT/agent-1201cc7"
git worktree add --detach "$OLD_AGENT_DIR" 1201cc7
printf '{"Replace":{"%s/go-agent/internal/agent/acceptance_node_test.go":"%s/tests/acceptance/node_helper_test.go"}}\n' \
  "$OLD_AGENT_DIR" "$PWD" > "$OLD_AGENT_ROOT/overlay.json"
(cd "$OLD_AGENT_DIR/go-agent" && go test -c -overlay="$OLD_AGENT_ROOT/overlay.json" ./internal/agent -o "$OLD_AGENT_ROOT/node.test")
(cd go-backend && go build -o "$OLD_AGENT_ROOT/paneld" ./cmd/paneld)
unshare --user --net --map-root-user --fork env FLZX_ACCEPTANCE_NS=1 \
  python3 tests/acceptance/panel_billing.py \
  --paneld "$OLD_AGENT_ROOT/paneld" --node-bin "$OLD_AGENT_ROOT/node.test" \
  --realm "$REALM" --geo-db "${GEO_DB:-}" \
  --output tests/acceptance/results/panel-billing-old-agent-1.0.6.json
git worktree remove --force "$OLD_AGENT_DIR"
rm -rf "$OLD_AGENT_ROOT"
```

## 2. 数据库升级、重启与备份恢复

```bash
# 8 项建库、升级、重复启动与备份恢复测试
(cd go-backend && go test ./internal/store/repo -run 'Test(FreshSchemaRefusesUnversionedNodeWithoutChangingIt|OpenPreservesUnsupportedForwardDatabase|OpenCreatesOnlyCoreSQLiteTables|OpenRestartsCurrentSchemaAndRejectsDifferentVersion|UpgradeV12NodeProtocolBlock|UpgradeV11WithBusinessRowsAndRevokedSessions|UpgradeV12NodeCountryOverride|BackupRestorePreservesForwardNetworkData)' -v -count=1)

# 真实路由/权限/探测命令与 SQLite：端口互联不改变规则、探测、流量及计费
(cd go-backend && go test ./tests/contract -run TestNetworkPortLinkAcceptanceNoRuleProbeTrafficOrBillingChanges -v -count=1)

# 后端全量测试与静态检查
(cd go-backend && go vet ./... && go test -count=1 ./...)
```

跨月流量重置只在单元测试中使用可控时钟验证，没有等待真实自然月切换。

### 2.1 从真实 1.1.0 标签持久升级与主控重启

脚本用 `git archive 1.1.0` 构建真实 1.1.0 面板，通过其接口创建节点（自动/手动归属地）、隧道、用户、两条完整 IX 规则、浏览器会话、流量计费数据和延迟设置，停止后用当前面板在同一 SQLite 文件上启动并重复重启。验证原有表行和会话保留、升级后无需重存规则即显示四个地区/两台服务器/两个外部节点、普通用户不可见隐藏配置、对角色的候选/写权限限制、端口互联在重启和改名后保留、解除后路径分开且规则/探测结果/流量/计费不变。默认使用仓库自带四地区样例 MMDB，不需要真实节点或网络命名空间，也不接触生产数据：

```bash
tests/acceptance/run_upgrade_1.1.0.sh \
  tests/acceptance/results/upgrade-from-1.1.0.json
```

## 3. 负载测量

```bash
# 热快照（100 / 1,000 / 10,000 段，集中与分散）
(cd go-backend && FLZX_RUN_LOAD=1 go test ./tests/load -run TestNetworkSnapshotLoad -v -count=1)

# 自动探测覆盖率（一个 180 秒周期，模拟时钟）
(cd go-backend && FLZX_RUN_LOAD=1 go test ./internal/http/handler -run TestLatencySchedulerCoverageLoad -v -count=1)

# 浏览器渲染、DOM、堆内存、拖动帧间隔与有界降级（开发服务器）
# 需要带 Playwright 的 Python 环境和 corepack/pnpm。
python tests/acceptance/frontend_load.py \
  --output tests/acceptance/results/frontend-load.json

# 生产构建测量：先构建，再用 vite preview 提供静态页面。
(cd vite-frontend && pnpm run build)
(cd vite-frontend && pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort) &
python tests/acceptance/frontend_load.py \
  --url http://127.0.0.1:4173 \
  --output tests/acceptance/results/frontend-load-production.json
# 完成后停止上面启动的 preview 进程。
```

## 4. 前端测试、生产构建与离线演示

```bash
(cd vite-frontend && pnpm install --frozen-lockfile)

# Node 单元测试（CI 同范围 195 项，含地图固定锚点/单点样式/就近点选/线路投影与状态/浮卡/键盘、概览搜索、纯 IP 校验、渲染上限与 nginx-csp）
(cd vite-frontend && bash -c 'shopt -s globstar nullglob; files=(src/pages/forward/**/*.test.ts src/pages/forward/**/*.test.js src/pages/forward/**/*.test.mjs src/utils/**/*.test.ts src/components/map/**/*.test.ts); node --experimental-strip-types --test "${files[@]}" scripts/nginx-csp.test.mjs')

# CI 范围之外另测（5 项，不属于上面的 195 项）
(cd vite-frontend && node --experimental-strip-types --test src/pages/node/agent-update.test.ts)

# 生产构建与离线演示包构建（6 admin 页面：dashboard/node/forward/tunnel/config/profile；含概览单点静态标记、整地区筛选、混合外部节点、完整路径目标类型标签与端口互联流程）
# 注意：check.mjs 会启动本地浏览器，仅用于 CI 或明确允许本地浏览器的环境；本轮个人版验收未运行该脚本，也未做远程浏览器核验。
(cd vite-frontend && pnpm run build)
(cd vite-frontend && VITE_DEMO=true VITE_BASE=/flzx/demo/ pnpm exec vite build --outDir dist-demo && node scripts/demo/check.mjs dist-demo)
```

Playwright 端到端测试的依赖安装与手动运行方式见 [`tests/e2e/README.md`](../e2e/README.md)。以下命令为历史复跑入口：多数用例（普通用户/角色、四页地图、菱形/避让/引线）基于 PR #32 旧口径，个人版未运行也未按新行为全套改写，不作为本版通过记录。两组用例分别使用独立的临时内存库，不要共用已经改密或已有业务数据的面板：

```bash
cd tests/e2e

# 正常组（114 项）：API、导航、完整路径与目标类型标签、2D 太平洋地图四态／线路／触控／密集标记／筛选与权限、大快照、完整 IX 验收与交接修复回归（含新增第 9 项单条转发快照同步）
python with_server.py -- pytest test_api.py test_dashboard.py::TestNavigation test_forward_network.py test_network_globe.py test_network_external_details.py test_globe_flags.py test_network_review_regression.py test_user_permissions.py test_ix_acceptance.py test_forward_target_label.py test_pacific_map.py test_pacific_map_routes.py test_pacific_map_selection_29.py test_pacific_map_touch.py test_map_markers_26.py test_pacific_map_filtering_30.py test_pacific_map_24_closeout.py test_pacific_map_review_fixes.py

# 首次改密组（13 项）：登录、首次强制改密与初始仪表盘
E2E_ADMIN_USER=admin_user python with_server.py -- pytest test_auth.py test_dashboard.py::TestDashboard
```

若在共享宿主并发下出现浏览器等待超时，先隔离复跑失败用例，区分环境抖动与功能失败：

```bash
cd tests/e2e
python with_server.py -- pytest \
  test_dashboard.py::TestNavigation::test_navigate_to_forward_page \
  test_forward_network.py::test_large_snapshot_renders_bounded_and_remains_operable
```

## 5. 文档构建

```bash
(cd doc && npm ci && npm run build)
```
