# 转发网络验收复跑

依赖只写入临时目录，不改项目模块。除特别说明外，在仓库根目录执行。

## 1. 隔离 Realm 与面板实际上报结算

需要 Linux user+network namespace、`unshare`、`ip`、`nftables`、Go、Python 3，以及经 SHA-256 校验的 Realm 2.9.6：

- 压缩包 `realm-x86_64-unknown-linux-musl.tar.gz`：`b1cc335547bea8bb2a88178bef12ec7f2363e36200e7ea1d4e1e67627929bf65`
- 解压后 `realm`：`6a1733bfc51e3d19743757ca08f4c81f36afe7972eab0607bef264fc99064208`

```bash
REALM=/path/to/realm \
GEO_DB=/path/to/country.mmdb \
tests/acceptance/run_panel_billing.sh tests/acceptance/results/panel-billing.json
```

脚本构建真实 `paneld` 和 Go overlay 节点助手（复用 Agent 的真实上报与 `kernel.Manager`），为两个节点各建独立 netns 和 nftables 表，经 Linux bridge 连接面板。覆盖普通倍率、零倍率、单向、双向、两个上游汇入同一共享下游、PROXY v1、落地下游关闭（上游成功 + 下游失败）、配额耗尽暂停和手动刷新限流。

## 2. 数据库升级、重启与备份恢复

```bash
(cd go-backend && go test ./internal/store/repo -run 'TestUpgradeV11|TestUpgradeV12NodeCountryOverride|TestBackupRestorePreservesForwardNetworkData' -v -count=1)
```

## 3. 负载测量

```bash
# 热快照（100 / 1,000 / 10,000 段，集中与分散）
(cd go-backend && FLZX_RUN_LOAD=1 go test ./tests/load -run TestNetworkSnapshotLoad -v -count=1)

# 自动探测覆盖率（一个 180 秒周期，模拟时钟）
(cd go-backend && FLZX_RUN_LOAD=1 go test ./internal/http/handler -run TestLatencySchedulerCoverageLoad -v -count=1)

# 浏览器渲染、DOM、堆内存、拖动帧间隔与有界降级
# 需要带 Playwright 的 Python 环境和 corepack/pnpm。
python tests/acceptance/frontend_load.py \
  --output tests/acceptance/results/frontend-load.json
```
