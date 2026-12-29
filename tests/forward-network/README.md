# 转发网络技术验证复跑说明

在仓库根目录使用 Bash。实验依赖只放在临时目录，不修改项目模块。需要 Go 1.26、Node 22、Linux x86_64 和可运行的 Chrome Headless Shell（通过 CHROME 指定绝对路径）。网络实验只使用回环地址，请确保 21001–21003 空闲。建议在测试机执行。

## 1. 离线地区核对

按 [DB-IP Country Lite](https://db-ip.com/db/download/ip-to-country-lite) 使用条件取得 2026-12 版 MMDB，解压后将 DBIP 指向其绝对路径。除下载数据和依赖外，不向样本 IP 发请求。AWS 文件是滚动更新的，若摘要不同，应记录新日期和统计值。

```bash
set -eu
root="$PWD"
work=$(mktemp -d)
cp tests/forward-network/{geo.go,globe.cjs} "$work/"
cp "$DBIP" "$work/country.mmdb"
(
  cd "$work"
  curl -fsSL https://ip-ranges.amazonaws.com/geo-ip-feed.csv -o feed.csv
  sha256sum country.mmdb feed.csv
  go mod init flzx-check
  go get github.com/oschwald/maxminddb-golang/v2@v2.10.1
  go run geo.go
)
```

## 2. 地球绘制

在同一终端继续。脚本读取项目原型中的陆地点数据，页面在本机内存运行。limit 为 0 表示画出两端都可见的全部聚合线，64 表示绘制上限实验。

```bash
(
  cd "$work"
  npm install d3-geo@3.1.2 esbuild@0.28.2 playwright-core@1.66.1
  for round in 1 2 3; do
    CHROME="$CHROME" node globe.cjs "$root/vite-frontend/src/pages/forward/network-prototype.html"
  done
)
```

## 3. 节点 TCP 探测与转发

用 Go overlay 将临时测试编译进现有 Agent 包，测试文件不进入产品构建。Realm 版本及摘要取自 [Agent Dockerfile](../../go-agent/docker/Dockerfile)。

```bash
curl -fsSL https://github.com/zhboner/realm/releases/download/v2.9.6/realm-x86_64-unknown-linux-musl.tar.gz -o "$work/realm.tgz"
echo "b1cc335547bea8bb2a88178bef12ec7f2363e36200e7ea1d4e1e67627929bf65  $work/realm.tgz" | sha256sum -c -
tar -C "$work" -xzf "$work/realm.tgz" realm
printf '{"Replace":{"%s/go-agent/internal/agent/network_validation_test.go":"%s/tests/forward-network/probe/probe_test.go"}}\n' "$root" "$root" > "$work/overlay.json"
(cd go-agent && go test -c -overlay="$work/overlay.json" ./internal/agent -o "$work/agent.test")
REALM="$work/realm" "$work/agent.test" -test.run '^TestNetworkValidation$' -test.v
```

## 4. 独立网络命名空间计数

可选，需要测试机具备非交互 sudo、unshare、ip、nft 和 setpriv。脚本只在新网络命名空间中配置回环和计数器，再降权运行测试。命名空间创建失败时停止，不在宿主网络运行规则。

```bash
sh tests/forward-network/probe/meter.sh "$work/agent.test" "$work/realm"
```
